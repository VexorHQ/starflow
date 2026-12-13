#![no_std]
//! Starflow Registry — Soroban username registry.
//!
//! Maps a human username to a Stellar account address, on-chain, so any
//! Starflow client resolves the same name to the same person. Registration
//! requires the owner's own authorization: nobody can register a name to
//! an account they do not control, and a taken name cannot be re-registered.

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, String};

#[contracttype]
pub enum DataKey {
    /// username -> owner address
    Name(String),
    /// owner address -> username (reverse lookup for history display)
    Owner(Address),
}

#[contract]
pub struct StarflowRegistry;

#[contractimpl]
impl StarflowRegistry {
    /// Register `username` for `owner`. The owner must authorize, the name
    /// must be 3–20 characters, and it must not already be taken. One
    /// account holds one username in this demo registry.
    pub fn register(env: Env, username: String, owner: Address) {
        owner.require_auth();
        let len = username.len();
        assert!((3..=20).contains(&len), "username must be 3-20 characters");
        // Same charset every client enforces, so "Maya" and "maya"
        // can never become two different on-chain people.
        for b in username.to_bytes().iter() {
            assert!(
                b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_',
                "username must be lowercase letters, numbers or underscores"
            );
        }
        assert!(
            !env.storage().persistent().has(&DataKey::Name(username.clone())),
            "username taken"
        );
        assert!(
            !env.storage().persistent().has(&DataKey::Owner(owner.clone())),
            "account already has a username"
        );
        env.storage()
            .persistent()
            .set(&DataKey::Name(username.clone()), &owner);
        env.storage()
            .persistent()
            .set(&DataKey::Owner(owner), &username);
    }

    /// Resolve a username to its account address, if registered.
    pub fn resolve(env: Env, username: String) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Name(username))
    }

    /// Reverse lookup: the username registered to an account, if any.
    pub fn username_of(env: Env, owner: Address) -> Option<String> {
        env.storage().persistent().get(&DataKey::Owner(owner))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    fn setup() -> (Env, StarflowRegistryClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(StarflowRegistry, ());
        let client = StarflowRegistryClient::new(&env, &contract_id);
        (env, client)
    }

    #[test]
    fn register_and_resolve() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        let name = String::from_str(&env, "maya");
        assert_eq!(client.resolve(&name), None);
        client.register(&name, &owner);
        assert_eq!(client.resolve(&name), Some(owner.clone()));
        assert_eq!(client.username_of(&owner), Some(name));
    }

    #[test]
    #[should_panic(expected = "username taken")]
    fn duplicate_name_fails() {
        let (env, client) = setup();
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        let name = String::from_str(&env, "maya");
        client.register(&name, &a);
        client.register(&name, &b);
    }

    #[test]
    #[should_panic(expected = "account already has a username")]
    fn second_name_for_same_account_fails() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        client.register(&String::from_str(&env, "maya"), &owner);
        client.register(&String::from_str(&env, "maya2"), &owner);
    }

    #[test]
    #[should_panic(expected = "username must be 3-20 characters")]
    fn short_name_fails() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        client.register(&String::from_str(&env, "ab"), &owner);
    }

    #[test]
    #[should_panic(expected = "lowercase letters")]
    fn uppercase_name_fails() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        client.register(&String::from_str(&env, "Maya"), &owner);
    }

    #[test]
    #[should_panic(expected = "lowercase letters")]
    fn punctuation_name_fails() {
        let (env, client) = setup();
        let owner = Address::generate(&env);
        client.register(&String::from_str(&env, "maya!"), &owner);
    }
}
