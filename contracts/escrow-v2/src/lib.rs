#![no_std]
//! Starflow Escrow v2 — milestone escrow with dispute + arbiter.
//!
//! A depositor locks the sum of milestone amounts for a beneficiary.
//! Milestones release one at a time, in order, by the depositor. Either
//! party may raise a dispute, which freezes releases; the named arbiter
//! then decides: remaining funds to the beneficiary, or back to the
//! depositor. After the deadline the depositor may refund whatever is
//! still locked (unless a dispute is open — the arbiter decides then).
//! Funds sit in this contract throughout; Starflow never custodies them.

use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, Vec};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    Active,
    Disputed,
    Completed,
    Refunded,
    ResolvedToBeneficiary,
    ResolvedToDepositor,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct EscrowV2 {
    pub depositor: Address,
    pub beneficiary: Address,
    pub arbiter: Address,
    pub token: Address,
    pub milestones: Vec<i128>,
    pub released_count: u32,
    pub released_total: i128,
    pub total: i128,
    pub deadline: u64,
    pub status: Status,
}

#[contracttype]
pub enum DataKey {
    Escrow(u64),
    NextId,
}

#[contract]
pub struct StarflowEscrowV2;

impl StarflowEscrowV2 {
    fn remaining(e: &EscrowV2) -> i128 {
        e.total - e.released_total
    }
    fn save(env: &Env, id: u64, e: &EscrowV2) {
        env.storage().persistent().set(&DataKey::Escrow(id), e);
    }
    fn pay(env: &Env, e: &EscrowV2, to: &Address, amount: i128) {
        if amount > 0 {
            token::Client::new(env, &e.token).transfer(
                &env.current_contract_address(),
                to,
                &amount,
            );
        }
    }
}

#[contractimpl]
impl StarflowEscrowV2 {
    /// Lock the sum of `milestones` from `depositor` for `beneficiary`,
    /// with `arbiter` as dispute judge. Returns the escrow id.
    pub fn create_milestones(
        env: Env,
        depositor: Address,
        beneficiary: Address,
        arbiter: Address,
        token: Address,
        milestones: Vec<i128>,
        deadline: u64,
    ) -> u64 {
        depositor.require_auth();
        assert!(!milestones.is_empty(), "need at least one milestone");
        assert!(beneficiary != depositor, "beneficiary must differ from depositor");
        assert!(arbiter != depositor && arbiter != beneficiary, "arbiter must be a third party");
        assert!(milestones.len() <= 12, "too many milestones");
        assert!(deadline > env.ledger().timestamp(), "deadline in the past");
        let mut total: i128 = 0;
        for m in milestones.iter() {
            assert!(m > 0, "milestone must be positive");
            total += m;
        }
        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        token::Client::new(&env, &token).transfer(
            &depositor,
            &env.current_contract_address(),
            &total,
        );
        let escrow = EscrowV2 {
            depositor,
            beneficiary,
            arbiter,
            token,
            milestones,
            released_count: 0,
            released_total: 0,
            total,
            deadline,
            status: Status::Active,
        };
        Self::save(&env, id, &escrow);
        id
    }

    /// Release the next unreleased milestone to the beneficiary.
    /// Only the depositor, only while no dispute is open.
    pub fn release_milestone(env: Env, id: u64) -> i128 {
        let mut e = Self::get(env.clone(), id);
        e.depositor.require_auth();
        assert!(e.status == Status::Active, "escrow not active");
        let idx = e.released_count;
        assert!((idx as u32) < e.milestones.len(), "all milestones released");
        let amount = e.milestones.get(idx).unwrap();
        e.released_count += 1;
        e.released_total += amount;
        if e.released_count == e.milestones.len() {
            e.status = Status::Completed;
        }
        Self::save(&env, id, &e);
        Self::pay(&env, &e, &e.beneficiary.clone(), amount);
        amount
    }

    /// Release everything still locked to the beneficiary (depositor).
    pub fn release_all(env: Env, id: u64) -> i128 {
        let mut e = Self::get(env.clone(), id);
        e.depositor.require_auth();
        assert!(e.status == Status::Active, "escrow not active");
        let amount = Self::remaining(&e);
        e.released_count = e.milestones.len();
        e.released_total = e.total;
        e.status = Status::Completed;
        Self::save(&env, id, &e);
        Self::pay(&env, &e, &e.beneficiary.clone(), amount);
        amount
    }

    /// Raise a dispute. Either party; freezes milestone releases until
    /// the arbiter resolves it.
    pub fn dispute(env: Env, id: u64, caller: Address) {
        let mut e = Self::get(env.clone(), id);
        caller.require_auth();
        assert!(
            caller == e.depositor || caller == e.beneficiary,
            "only a party can dispute"
        );
        assert!(e.status == Status::Active, "escrow not active");
        e.status = Status::Disputed;
        Self::save(&env, id, &e);
    }

    /// Arbiter decision on a disputed escrow: remaining funds go to the
    /// beneficiary (`to_beneficiary = true`) or back to the depositor.
    pub fn resolve_dispute(env: Env, id: u64, to_beneficiary: bool) -> i128 {
        let mut e = Self::get(env.clone(), id);
        e.arbiter.require_auth();
        assert!(e.status == Status::Disputed, "no open dispute");
        let amount = Self::remaining(&e);
        if to_beneficiary {
            e.released_count = e.milestones.len();
            e.released_total = e.total;
            e.status = Status::ResolvedToBeneficiary;
            Self::save(&env, id, &e);
            Self::pay(&env, &e, &e.beneficiary.clone(), amount);
        } else {
            e.status = Status::ResolvedToDepositor;
            Self::save(&env, id, &e);
            Self::pay(&env, &e, &e.depositor.clone(), amount);
        }
        amount
    }

    /// Refund still-locked funds to the depositor after the deadline.
    /// Blocked while a dispute is open.
    pub fn refund(env: Env, id: u64) -> i128 {
        let mut e = Self::get(env.clone(), id);
        e.depositor.require_auth();
        assert!(e.status == Status::Active, "escrow not active");
        assert!(
            env.ledger().timestamp() >= e.deadline,
            "deadline not reached"
        );
        let amount = Self::remaining(&e);
        e.status = Status::Refunded;
        Self::save(&env, id, &e);
        Self::pay(&env, &e, &e.depositor.clone(), amount);
        amount
    }

    pub fn get(env: Env, id: u64) -> EscrowV2 {
        env.storage()
            .persistent()
            .get(&DataKey::Escrow(id))
            .expect("escrow not found")
    }

    pub fn count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::{StellarAssetClient, TokenClient},
        vec,
    };

    fn setup() -> (
        Env,
        StarflowEscrowV2Client<'static>,
        Address,
        Address,
        Address,
        Address,
    ) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000);
        let contract_id = env.register(StarflowEscrowV2, ());
        let client = StarflowEscrowV2Client::new(&env, &contract_id);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let arbiter = Address::generate(&env);
        let issuer = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(issuer).address();
        StellarAssetClient::new(&env, &token_id).mint(&depositor, &1_000);
        (env, client, depositor, beneficiary, arbiter, token_id)
    }

    #[test]
    fn milestones_release_in_order() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128, 150, 250],
            &2_000,
        );
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&dep), 500);
        assert_eq!(client.release_milestone(&id), 100);
        assert_eq!(token.balance(&ben), 100);
        assert_eq!(client.get(&id).released_count, 1);
        assert_eq!(client.release_milestone(&id), 150);
        assert_eq!(client.release_milestone(&id), 250);
        assert_eq!(token.balance(&ben), 500);
        assert_eq!(client.get(&id).status, Status::Completed);
    }

    #[test]
    fn dispute_freezes_and_arbiter_releases() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128, 300],
            &2_000,
        );
        client.release_milestone(&id);
        client.dispute(&id, &ben);
        assert_eq!(client.get(&id).status, Status::Disputed);
        assert_eq!(client.resolve_dispute(&id, &true), 300);
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&ben), 400);
        assert_eq!(client.get(&id).status, Status::ResolvedToBeneficiary);
    }

    #[test]
    fn arbiter_can_refund_depositor() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 200i128, 200],
            &2_000,
        );
        client.dispute(&id, &dep);
        assert_eq!(client.resolve_dispute(&id, &false), 400);
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&dep), 1_000);
        assert_eq!(token.balance(&ben), 0);
        assert_eq!(client.get(&id).status, Status::ResolvedToDepositor);
    }

    #[test]
    #[should_panic(expected = "escrow not active")]
    fn release_during_dispute_fails() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128],
            &2_000,
        );
        client.dispute(&id, &dep);
        client.release_milestone(&id);
    }

    #[test]
    #[should_panic(expected = "only a party can dispute")]
    fn outsider_cannot_dispute() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128],
            &2_000,
        );
        let outsider = Address::generate(&env);
        client.dispute(&id, &outsider);
    }

    #[test]
    fn refund_remaining_after_deadline() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128, 300],
            &2_000,
        );
        client.release_milestone(&id);
        env.ledger().set_timestamp(2_001);
        assert_eq!(client.refund(&id), 300);
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&dep), 900);
        assert_eq!(token.balance(&ben), 100);
        assert_eq!(client.get(&id).status, Status::Refunded);
    }

    #[test]
    #[should_panic(expected = "deadline not reached")]
    fn refund_before_deadline_fails() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 100i128],
            &2_000,
        );
        client.refund(&id);
    }

    #[test]
    fn release_all_completes() {
        let (env, client, dep, ben, arb, token_id) = setup();
        let id = client.create_milestones(
            &dep, &ben, &arb, &token_id,
            &vec![&env, 40i128, 60],
            &2_000,
        );
        assert_eq!(client.release_all(&id), 100);
        assert_eq!(client.get(&id).status, Status::Completed);
    }
}
