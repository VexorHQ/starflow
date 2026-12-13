#![no_std]
//! Starflow Profile — on-chain per-account settings store.
//!
//! Contacts, schedules, tiers, subscriptions and split config used to
//! live only in one browser's localStorage. They now live here, keyed by
//! (owner, key), as JSON strings the client interprets. Writes require
//! the owner's own authorization, so nobody can rewrite another user's
//! settings; reads are public, like the username registry. localStorage
//! remains only as an offline cache of what this contract holds.

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, String, Symbol};

#[contracttype]
pub enum DataKey {
    /// (owner, setting key) -> JSON value
    Setting(Address, Symbol),
}

const MAX_VALUE_LEN: u32 = 8192;

#[contract]
pub struct StarflowProfile;

#[contractimpl]
impl StarflowProfile {
    /// Store `value` (JSON, client-interpreted) under `key` for `owner`.
    /// The owner must authorize the write.
    pub fn set(env: Env, owner: Address, key: Symbol, value: String) {
        owner.require_auth();
        assert!(value.len() <= MAX_VALUE_LEN, "value too large");
        env.storage()
            .persistent()
            .set(&DataKey::Setting(owner, key), &value);
    }

    /// Read one setting. None when the owner never stored that key.
    pub fn get(env: Env, owner: Address, key: Symbol) -> Option<String> {
        env.storage()
            .persistent()
            .get(&DataKey::Setting(owner, key))
    }

    /// Remove one setting. The owner must authorize.
    pub fn remove(env: Env, owner: Address, key: Symbol) {
        owner.require_auth();
        env.storage()
            .persistent()
            .remove(&DataKey::Setting(owner, key));
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup() -> (Env, StarflowProfileClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(StarflowProfile, ());
        let client = StarflowProfileClient::new(&env, &contract_id);
        (env, client)
    }

    #[test]
    fn set_get_roundtrip() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        let key = Symbol::new(&env, "contacts");
        assert_eq!(client.get(&owner, &key), None);
        let value = String::from_str(&env, "[\"maya\",\"kenji\"]");
        client.set(&owner, &key, &value);
        assert_eq!(client.get(&owner, &key), Some(value));
    }

    #[test]
    fn overwrite_and_isolation() {
        let (env, client) = setup();
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        let key = Symbol::new(&env, "tiers");
        client.set(&a, &key, &String::from_str(&env, "v1"));
        client.set(&a, &key, &String::from_str(&env, "v2"));
        assert_eq!(
            client.get(&a, &key),
            Some(String::from_str(&env, "v2"))
        );
        // Another owner's same key is untouched.
        assert_eq!(client.get(&b, &key), None);
        client.set(&b, &key, &String::from_str(&env, "b-tiers"));
        assert_eq!(
            client.get(&a, &key),
            Some(String::from_str(&env, "v2"))
        );
    }

    #[test]
    fn remove_clears() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        let key = Symbol::new(&env, "recurring");
        client.set(&owner, &key, &String::from_str(&env, "[]"));
        client.remove(&owner, &key);
        assert_eq!(client.get(&owner, &key), None);
    }

    #[test]
    #[should_panic(expected = "value too large")]
    fn oversized_value_fails() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        let big = String::from_str(&env, &"x".repeat((MAX_VALUE_LEN + 1) as usize));
        client.set(&owner, &Symbol::new(&env, "contacts"), &big);
    }
}
