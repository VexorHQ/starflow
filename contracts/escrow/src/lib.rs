#![no_std]
//! Starflow Escrow — Soroban contract.
//!
//! A depositor locks tokens for a beneficiary. The depositor can release
//! the funds to the beneficiary at any time, or refund them to themselves
//! once the deadline has passed. Funds sit in this contract in between,
//! so neither side has to trust the other (or Starflow) with custody.

use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum Status {
    Locked,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Escrow {
    pub depositor: Address,
    pub beneficiary: Address,
    pub token: Address,
    pub amount: i128,
    pub deadline: u64,
    pub status: Status,
}

#[contracttype]
pub enum DataKey {
    Escrow(u64),
    NextId,
}

#[contract]
pub struct StarflowEscrow;

#[contractimpl]
impl StarflowEscrow {
    /// Lock `amount` of `token` from `depositor` for `beneficiary`.
    /// Returns the escrow id. `deadline` is a unix timestamp after which
    /// the depositor may refund instead of release.
    pub fn create(
        env: Env,
        depositor: Address,
        beneficiary: Address,
        token: Address,
        amount: i128,
        deadline: u64,
    ) -> u64 {
        depositor.require_auth();
        assert!(amount > 0, "amount must be positive");
        assert!(beneficiary != depositor, "beneficiary must differ from depositor");
        assert!(deadline > env.ledger().timestamp(), "deadline in the past");

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));

        token::Client::new(&env, &token).transfer(
            &depositor,
            &env.current_contract_address(),
            &amount,
        );

        let escrow = Escrow {
            depositor,
            beneficiary,
            token,
            amount,
            deadline,
            status: Status::Locked,
        };
        env.storage().persistent().set(&DataKey::Escrow(id), &escrow);
        id
    }

    /// Release locked funds to the beneficiary. Only the depositor.
    pub fn release(env: Env, id: u64) {
        let mut escrow = Self::get(env.clone(), id);
        escrow.depositor.require_auth();
        assert!(escrow.status == Status::Locked, "escrow not locked");
        escrow.status = Status::Released;
        env.storage().persistent().set(&DataKey::Escrow(id), &escrow);
        token::Client::new(&env, &escrow.token).transfer(
            &env.current_contract_address(),
            &escrow.beneficiary,
            &escrow.amount,
        );
    }

    /// Refund locked funds to the depositor after the deadline.
    pub fn refund(env: Env, id: u64) {
        let mut escrow = Self::get(env.clone(), id);
        escrow.depositor.require_auth();
        assert!(escrow.status == Status::Locked, "escrow not locked");
        assert!(
            env.ledger().timestamp() >= escrow.deadline,
            "deadline not reached"
        );
        escrow.status = Status::Refunded;
        env.storage().persistent().set(&DataKey::Escrow(id), &escrow);
        token::Client::new(&env, &escrow.token).transfer(
            &env.current_contract_address(),
            &escrow.depositor,
            &escrow.amount,
        );
    }

    pub fn get(env: Env, id: u64) -> Escrow {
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
    };

    fn setup() -> (Env, StarflowEscrowClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000);
        let contract_id = env.register(StarflowEscrow, ());
        let client = StarflowEscrowClient::new(&env, &contract_id);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let issuer = Address::generate(&env);
        let token_id = env
            .register_stellar_asset_contract_v2(issuer)
            .address();
        StellarAssetClient::new(&env, &token_id).mint(&depositor, &1_000);
        (env, client, depositor, beneficiary, token_id)
    }

    #[test]
    fn create_and_release() {
        let (env, client, depositor, beneficiary, token_id) = setup();
        let id = client.create(&depositor, &beneficiary, &token_id, &400, &2_000);
        assert_eq!(id, 0);
        assert_eq!(client.count(), 1);
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&depositor), 600);
        assert_eq!(token.balance(&beneficiary), 0);
        client.release(&id);
        assert_eq!(token.balance(&beneficiary), 400);
        assert_eq!(client.get(&id).status, Status::Released);
    }

    #[test]
    fn refund_after_deadline() {
        let (env, client, depositor, beneficiary, token_id) = setup();
        let id = client.create(&depositor, &beneficiary, &token_id, &250, &2_000);
        env.ledger().set_timestamp(2_001);
        client.refund(&id);
        let token = TokenClient::new(&env, &token_id);
        assert_eq!(token.balance(&depositor), 1_000);
        assert_eq!(client.get(&id).status, Status::Refunded);
    }

    #[test]
    #[should_panic(expected = "deadline not reached")]
    fn refund_before_deadline_fails() {
        let (_env, client, depositor, beneficiary, token_id) = setup();
        let id = client.create(&depositor, &beneficiary, &token_id, &250, &2_000);
        client.refund(&id);
    }

    #[test]
    #[should_panic(expected = "escrow not locked")]
    fn double_release_fails() {
        let (_env, client, depositor, beneficiary, token_id) = setup();
        let id = client.create(&depositor, &beneficiary, &token_id, &100, &2_000);
        client.release(&id);
        client.release(&id);
    }
}
