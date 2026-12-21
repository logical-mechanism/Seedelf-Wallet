use seedelf_crypto::register::Register;
use seedelf_wasm::api;

mod deep;

// Same vector as seedelf-crypto's `random_register` test: sk = 18446744073709551606.
const VECTOR_SK: &str = "000000000000000000000000000000000000000000000000fffffffffffffff6";
const G1: &str = "97f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb";
const VECTOR_PUBLIC_VALUE: &str = "82dcf46570656ca0d6fb143b8e7c2816b20cb1a6434ca4c8c95c624443c22c9e1d40ad0df5de088b19a4b44b685b8475";
// The BLS12-381 scalar field order r, big-endian.
const R: &str = "73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001";

#[test]
fn scalar_from_hex_matches_known_vector() {
    let sk = api::scalar_from_hex(VECTOR_SK).unwrap();
    let register = Register::create(sk).unwrap();
    assert_eq!(register.generator, G1);
    assert_eq!(register.public_value, VECTOR_PUBLIC_VALUE);
}

#[test]
fn scalar_from_hex_rejects_bad_input() {
    assert!(api::scalar_from_hex(&"00".repeat(32)).is_err(), "zero");
    assert!(api::scalar_from_hex(R).is_err(), "equal to r");
    assert!(api::scalar_from_hex(&"ff".repeat(32)).is_err(), "above r");
    assert!(api::scalar_from_hex(&"01".repeat(31)).is_err(), "31 bytes");
    assert!(api::scalar_from_hex("zz").is_err(), "not hex");
}

#[test]
fn rerandomized_register_stays_owned_and_proves() {
    let sk = api::scalar_from_hex(VECTOR_SK).unwrap();
    let register = api::rerandomize(&Register::create(sk).unwrap()).unwrap();
    assert_ne!(register.generator, G1);
    assert!(register.is_valid().unwrap());
    assert!(register.is_owned(sk).unwrap());

    let vkh = "ab".repeat(28);
    let (z, g_r) =
        seedelf_crypto::schnorr::create_proof(register.clone(), sk, vkh.clone()).unwrap();
    assert!(api::verify_proof(&register, &z, &g_r, &vkh).unwrap());
    assert!(!api::verify_proof(&register, &z, &g_r, &"cd".repeat(28)).unwrap());
}

/// Whether a Seedelf spend built in the wallet declares budgets that cover
/// what its scripts use, as the ledger checks: measured again here, against
/// `rows` (what it spends) and the bundled references.
fn covers(
    tx_cbor: &str,
    rows: &[seedelf_koios::koios::UtxoResponse],
    params: &serde_json::Value,
) -> bool {
    use seedelf_core::eval;
    let bytes = hex::decode(tx_cbor).unwrap();
    let mut known: Vec<eval::Resolved> =
        rows.iter().map(|r| eval::resolve_row(r).unwrap()).collect();
    known.extend(eval::seedelf_references(true).unwrap());
    let cost_model = seedelf_koios::koios::ProtocolParameters::from_koios(params)
        .unwrap()
        .cost_model_v3;
    let answer = eval::evaluate(&bytes, &known, &cost_model, true).unwrap();
    eval::declared_covers(&bytes, &answer).unwrap().is_ok()
}

#[test]
fn vault_entropy_gives_the_phrase_keys() {
    // Unlock derives every key from the vault's entropy, without writing the
    // phrase out: the keys must be the ones the phrase gives.
    use seedelf_wasm::{
        Network, SeedelfKey, WasmCardanoAccount as CardanoAccount,
        WasmOneTimeAccounts as OneTimeAccounts,
    };
    let abandon_art = format!("{}art", "abandon ".repeat(23));
    let entropy = vec![0u8; 32];

    let seedelf = SeedelfKey::from_entropy(entropy.clone(), 0).unwrap();
    let from_phrase = SeedelfKey::from_phrase(abandon_art.clone(), 0).unwrap();
    assert_eq!(
        seedelf.base_register().unwrap().public_value,
        from_phrase.base_register().unwrap().public_value
    );

    let cardano = CardanoAccount::from_entropy(entropy.clone(), 0).unwrap();
    let from_phrase = CardanoAccount::from_phrase(abandon_art.clone(), 0).unwrap();
    assert_eq!(
        cardano.account_public_key(),
        from_phrase.account_public_key()
    );

    let one_time = OneTimeAccounts::from_entropy(entropy).unwrap();
    let from_phrase = OneTimeAccounts::from_phrase(abandon_art).unwrap();
    assert_eq!(
        one_time.address(Network::Preprod, 3).unwrap(),
        from_phrase.address(Network::Preprod, 3).unwrap()
    );
}

mod move_in {
    use std::collections::BTreeSet;

    use pallas_crypto::key::ed25519::{PublicKey, Signature};
    use pallas_traverse::MultiEraTx;
    use seedelf_crypto::cardano::{CardanoAccount, Role};
    use seedelf_crypto::schnorr::random_scalar;
    use seedelf_koios::koios::UtxoResponse;
    use seedelf_wasm::api::{
        self, MoveInRequest, PathedUtxo, SendPayment, SendRequest, TokenAmount,
    };
    use serde_json::{Value, json};

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn params() -> Value {
        let rows: Value = serde_json::from_str(include_str!(
            "../../../seedelf-core/tests/fixtures/epoch_params.json"
        ))
        .unwrap();
        rows[0].clone()
    }

    /// The 12-word phrase's real preprod UTxOs (recorded by the extension's
    /// tests/fixtures/record-koios.mjs), each with its derivation path.
    pub(super) fn account_utxos(account: &CardanoAccount) -> Vec<PathedUtxo> {
        let doc: Value = serde_json::from_str(include_str!(
            "../../extension/tests/fixtures/koios-preprod.json"
        ))
        .unwrap();
        let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
        let rows = doc["accounts"][&stake]["account_utxos"]
            .as_array()
            .unwrap()
            .clone();
        let mut paths = Vec::new();
        for role in [Role::Receive, Role::Change] {
            for index in 0..20 {
                let addr = account
                    .base_address(true, role, index)
                    .unwrap()
                    .to_bech32()
                    .unwrap();
                paths.push((addr, role as u32, index));
            }
        }
        rows.into_iter()
            .filter_map(|row| {
                let (_, role, index) = paths
                    .iter()
                    .find(|(a, _, _)| a == row["address"].as_str().unwrap())?;
                Some(PathedUtxo {
                    utxo: serde_json::from_value(row).unwrap(),
                    role: *role,
                    index: *index,
                })
            })
            .collect()
    }

    fn request(
        utxos: Vec<PathedUtxo>,
        lovelace: Option<&str>,
        tokens: Vec<TokenAmount>,
    ) -> MoveInRequest {
        MoveInRequest {
            network: "preprod".into(),
            params: params(),
            utxos,
            lovelace: lovelace.map(String::from),
            tokens,
            withdrawal: None,
            invalid_hereafter: None,
        }
    }

    /// A bounty report against 1.11.3: a move-in of Seedelfs put them in the
    /// output carrying its ADA, which the private balance lists rather than
    /// counts. Each goes in an output of its own at its least, and the ADA in
    /// one holding none where it can stand alone; at the least, there's none.
    #[test]
    fn moves_seedelfs_in_each_in_an_output_of_its_own() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let policy = seedelf_core::constants::get_config(1, true)
            .unwrap()
            .contract
            .seedelf_policy_id;
        let names = [
            format!("5eed0e1f{}", "0d".repeat(28)),
            format!("5eed0e1f{}", "0e".repeat(28)),
        ];
        // Two Seedelfs someone sent the account, on 2 ₳.
        let mut utxos = account_utxos(&account);
        let mut sent = utxos[0].clone();
        sent.utxo.tx_hash = hex::encode([0x5e; 32]);
        sent.utxo.tx_index = 0;
        sent.utxo.value = "2000000".into();
        sent.utxo.asset_list = Some(
            names
                .iter()
                .map(|n| seedelf_koios::koios::Asset {
                    policy_id: policy.clone(),
                    asset_name: n.clone(),
                    quantity: "1".into(),
                    decimals: 0,
                    fingerprint: String::new(),
                })
                .collect(),
        );
        utxos.push(sent);
        let picked: Vec<TokenAmount> = names
            .iter()
            .map(|n| TokenAmount {
                policy_id: policy.clone(),
                asset_name: n.clone(),
                quantity: "1".into(),
            })
            .collect();
        let sk = random_scalar();
        // Each contract output: the Seedelfs it holds, and its lovelace.
        let deposited = |lovelace: &str| -> Vec<(usize, u64)> {
            let result = api::move_in(
                &account,
                sk,
                request(utxos.clone(), Some(lovelace), picked.clone()),
            )
            .unwrap();
            let bytes = hex::decode(&result.tx_cbor).unwrap();
            let tx = MultiEraTx::decode(&bytes).unwrap();
            tx.outputs()
                .iter()
                .filter(|o| o.datum().is_some())
                .map(|o| {
                    let seedelfs = o
                        .value()
                        .assets()
                        .iter()
                        .filter(|p| hex::encode(*p.policy()) == policy)
                        .map(|p| p.assets().len())
                        .sum();
                    (seedelfs, o.value().coin())
                })
                .collect()
        };
        let ten = deposited("10000000");
        assert_eq!(ten.len(), 3, "{ten:?}");
        assert_eq!(ten.iter().filter(|(s, _)| *s == 1).count(), 2, "{ten:?}");
        assert!(
            ten.iter().any(|(s, l)| *s == 0 && *l > 6_000_000),
            "the ADA beside no Seedelf: {ten:?}"
        );
        // Asked for less than the least, it's raised to the two Seedelfs' outputs alone,
        // each at its own least.
        let alone = |name: &str| {
            let params = seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap();
            let seedelf =
                seedelf_core::assets::Asset::new(policy.clone(), name.to_string(), 1).unwrap();
            let held = seedelf_core::assets::Assets::new().add(seedelf).unwrap();
            seedelf_core::transaction::wallet_minimum_lovelace_with_assets(&params, held).unwrap()
        };
        let mut least = deposited("1");
        least.sort();
        let mut want: Vec<(usize, u64)> = names.iter().map(|n| (1, alone(n))).collect();
        want.sort();
        assert_eq!(least, want);
    }

    #[test]
    fn signs_a_real_account_move_in_with_exactly_the_inputs_keys() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let utxos = account_utxos(&account);
        assert_eq!(
            utxos.len(),
            6,
            "the recorded account has 6 UTxOs at derived addresses"
        );
        let creds: std::collections::HashMap<String, String> = utxos
            .iter()
            .map(|p| {
                (
                    format!("{}#{}", p.utxo.tx_hash, p.utxo.tx_index),
                    p.utxo.payment_cred.clone(),
                )
            })
            .collect();

        let sk = random_scalar();
        // Part of the account's 3,000,000,000 tUSDM; the rest stays with the change.
        let tusdm = TokenAmount {
            policy_id: "e675b46e4d2242c991a8932a99db3044e80515ae14b4c4ccf6b3f4c9".into(),
            asset_name: "0014df10745553444d".into(),
            quantity: "1000000000".into(),
        };
        let result = api::move_in(
            &account,
            sk,
            request(utxos, Some("25000000"), vec![tusdm.clone()]),
        )
        .unwrap();
        assert_eq!(result.lovelace, "25000000");
        assert_eq!(result.tokens.len(), 1);
        assert_eq!(result.tokens[0].policy_id, tusdm.policy_id);
        assert_eq!(result.tokens[0].quantity, "1000000000");
        // The change: the rest of the tUSDM, and the token that shares its UTxO.
        assert_eq!(result.change_tokens, 2);

        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(hex::encode(*tx.hash()), result.tx_hash);
        assert_eq!(tx.fee().unwrap().to_string(), result.fee);

        // Every witness is a valid signature of this transaction...
        let witnesses = tx.vkey_witnesses();
        let mut signers = BTreeSet::new();
        for w in witnesses.iter() {
            let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
            let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
            assert!(
                PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)),
                "signature verifies"
            );
            signers.insert(hex::encode(pallas_crypto::hash::Hasher::<224>::hash(&key)));
        }
        // ...by exactly the payment keys of the spent inputs.
        let spent: BTreeSet<String> = tx
            .inputs()
            .iter()
            .map(|i| creds[&format!("{}#{}", hex::encode(*i.hash()), i.index())].clone())
            .collect();
        assert_eq!(signers, spent);
        assert_eq!(witnesses.len(), spent.len());

        // Only the contract deposits carry a datum (the core tests check the registers).
        let with_datum = tx.outputs().iter().filter_map(|o| o.datum()).count();
        assert_eq!(with_datum, result.deposit_outputs);
    }

    #[test]
    fn refuses_a_utxo_that_is_not_at_its_path() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let mut utxos = account_utxos(&account);
        utxos[0].index += 1;
        let err = api::move_in(
            &account,
            random_scalar(),
            request(utxos, Some("5000000"), vec![]),
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("is not under the account's payment key"),
            "{err}"
        );

        for (amount, reason) in [
            ("45000000000000001", "more than all the ADA there is"),
            (
                "99999999999999999999999999999999999999999",
                "whole number of lovelace",
            ),
            ("12.5", "whole number of lovelace"),
        ] {
            let err = api::move_in(
                &account,
                random_scalar(),
                request(account_utxos(&account), Some(amount), vec![]),
            )
            .unwrap_err();
            assert!(err.to_string().contains(reason), "{amount}: {err}");
        }

        let mut staking = account_utxos(&account);
        staking[0].role = 2;
        let err =
            api::move_in(&account, random_scalar(), request(staking, None, vec![])).unwrap_err();
        assert!(
            err.to_string().contains("receive (0) or change (1)"),
            "{err}"
        );
    }

    /// A UTxO under the account's receive key 0, with `delegation` as its
    /// staking part: an enterprise address (none), or someone else's stake key.
    fn stray(
        account: &CardanoAccount,
        n: u8,
        payment: pallas_addresses::ShelleyPaymentPart,
        delegation: pallas_addresses::ShelleyDelegationPart,
        lovelace: u64,
    ) -> PathedUtxo {
        let address = pallas_addresses::ShelleyAddress::new(
            pallas_addresses::Network::Testnet,
            payment,
            delegation,
        );
        PathedUtxo {
            utxo: UtxoResponse {
                tx_hash: hex::encode([n; 32]),
                tx_index: 0,
                address: pallas_addresses::Address::Shelley(address)
                    .to_bech32()
                    .unwrap(),
                value: lovelace.to_string(),
                payment_cred: hex::encode(account.key_hash(Role::Receive, 0).unwrap()),
                asset_list: Some(vec![]),
                ..Default::default()
            },
            role: 0,
            index: 0,
        }
    }

    #[test]
    fn spends_the_payment_keys_money_whatever_its_staking_part() {
        use pallas_addresses::{ShelleyDelegationPart, ShelleyPaymentPart};
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let key = account.key_hash(Role::Receive, 0).unwrap();
        let theirs = CardanoAccount::from_phrase(PHRASE, 1)
            .unwrap()
            .key_hash(Role::Staking, 0)
            .unwrap();
        let enterprise = stray(
            &account,
            0xe1,
            ShelleyPaymentPart::Key(key),
            ShelleyDelegationPart::Null,
            40_000_000,
        );
        let franken = stray(
            &account,
            0xf1,
            ShelleyPaymentPart::Key(key),
            ShelleyDelegationPart::Key(theirs),
            30_000_000,
        );

        // Both are ours: Max spends them, signed by receive key 0 alone.
        let result = api::move_in(
            &account,
            random_scalar(),
            request(vec![enterprise, franken], None, vec![]),
        )
        .unwrap();
        assert_eq!(result.inputs, 2);
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let witnesses = tx.vkey_witnesses();
        assert_eq!(witnesses.len(), 1);
        let vkey: [u8; 32] = witnesses[0].vkey.to_vec().try_into().unwrap();
        assert_eq!(pallas_crypto::hash::Hasher::<224>::hash(&vkey), key);

        // A script whose hash happens to be our key's is not ours to sign for.
        let script = stray(
            &account,
            0x5c,
            ShelleyPaymentPart::Script(key),
            ShelleyDelegationPart::Null,
            40_000_000,
        );
        let err = api::move_in(
            &account,
            random_scalar(),
            request(vec![script], None, vec![]),
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("is not under the account's payment key"),
            "{err}"
        );
    }

    pub(super) fn tusdm(quantity: &str) -> TokenAmount {
        TokenAmount {
            policy_id: "e675b46e4d2242c991a8932a99db3044e80515ae14b4c4ccf6b3f4c9".into(),
            asset_name: "0014df10745553444d".into(),
            quantity: quantity.into(),
        }
    }

    #[test]
    fn a_short_move_in_goes_up_to_the_least_the_deposit_needs() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        for asked in ["0", "900000"] {
            let result = api::move_in(
                &account,
                random_scalar(),
                request(account_utxos(&account), Some(asked), vec![tusdm("1")]),
            )
            .unwrap();
            let minimum = result.minimum.clone().unwrap();
            assert_eq!(result.lovelace, minimum, "{asked} goes up to the minimum");
            let minimum: u64 = minimum.parse().unwrap();
            assert!(minimum > 1_000_000 && minimum < 2_000_000, "{minimum}");
        }
        // Max has no minimum to speak of.
        let max = api::move_in(
            &account,
            random_scalar(),
            request(account_utxos(&account), None, vec![]),
        )
        .unwrap();
        assert_eq!(max.minimum, None);
    }

    /// The 15-word vector phrase's receive address: someone else's.
    fn theirs() -> String {
        let doc: Value = serde_json::from_str(include_str!(
            "../../../seedelf-crypto/tests/vectors/cardano_account.json"
        ))
        .unwrap();
        doc["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 15)
            .unwrap()["preprod"]["receive_0"]
            .as_str()
            .unwrap()
            .to_string()
    }

    pub(super) fn send(
        utxos: Vec<PathedUtxo>,
        to: &str,
        lovelace: Option<&str>,
        tokens: Vec<TokenAmount>,
    ) -> SendRequest {
        SendRequest {
            network: "preprod".into(),
            params: params(),
            utxos,
            payments: vec![SendPayment {
                to: to.into(),
                recipient: None,
                lovelace: lovelace.map(String::from),
                tokens,
            }],
            withdrawal: None,
            note: None,
            invalid_hereafter: None,
        }
    }

    /// A testnet Byron address (Pallas's own vector), as base58.
    const BYRON: &str = "37btjrVyb4KDXBNC4haBVPCrro8AQPHwvCMp3RFhhSVWwfFmZ6wwzSK6JK1hY6wHNmtrpTf1kdbva8TCneM2YsiXT7mrzT21EacHnPpz5YyUdj64na";

    /// Each output's address, lovelace, and whether it carries a datum.
    fn outputs_with_datums(tx_cbor: &str) -> Vec<(String, u64, bool)> {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        tx.outputs()
            .iter()
            .map(|o| {
                (
                    o.address().unwrap().to_bech32().unwrap(),
                    o.value().coin(),
                    o.datum().is_some(),
                )
            })
            .collect()
    }

    /// An output's address, lovelace and tokens, `policy.name` → quantity.
    type Paid = (String, u64, Vec<(String, u64)>);

    fn outputs(tx_cbor: &str) -> Vec<Paid> {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        tx.outputs()
            .iter()
            .map(|o| {
                let tokens = o
                    .value()
                    .assets()
                    .iter()
                    .flat_map(|p| {
                        p.assets()
                            .iter()
                            .map(|a| {
                                (
                                    format!(
                                        "{}.{}",
                                        hex::encode(*p.policy()),
                                        hex::encode(a.name())
                                    ),
                                    a.output_coin().unwrap(),
                                )
                            })
                            .collect::<Vec<_>>()
                    })
                    .collect();
                (
                    o.address().unwrap().to_bech32().unwrap(),
                    o.value().coin(),
                    tokens,
                )
            })
            .collect()
    }

    #[test]
    fn sends_to_an_address_signed_by_exactly_the_inputs_keys() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let utxos = account_utxos(&account);
        let creds: std::collections::HashMap<String, String> = utxos
            .iter()
            .map(|p| {
                (
                    format!("{}#{}", p.utxo.tx_hash, p.utxo.tx_index),
                    p.utxo.payment_cred.clone(),
                )
            })
            .collect();
        let to = theirs();
        let result = api::account_send(
            &account,
            send(utxos, &to, Some("3000000"), vec![tusdm("1000000000")]),
        )
        .unwrap();
        assert!(!result.max);
        assert_eq!(result.payments.len(), 1);
        assert_eq!(result.payments[0].to, to);
        assert_eq!(result.payments[0].lovelace, "3000000");
        assert_eq!(result.payments[0].tokens, vec![tusdm("1000000000")]);
        assert_eq!(
            result.change_tokens, 2,
            "the rest of the tUSDM, and its neighbour"
        );

        // Exactly the payment to the address, and nothing into the contract.
        let outs = outputs(&result.tx_cbor);
        let paid: Vec<_> = outs.iter().filter(|(a, _, _)| *a == to).collect();
        assert_eq!(paid.len(), 1);
        assert_eq!(paid[0].1, 3_000_000);
        assert_eq!(
            paid[0].2,
            vec![(
                "e675b46e4d2242c991a8932a99db3044e80515ae14b4c4ccf6b3f4c9.0014df10745553444d"
                    .to_string(),
                1_000_000_000
            )]
        );
        let home = account
            .base_address(true, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap();
        assert!(
            outs.iter().all(|(a, _, _)| *a == to || *a == home),
            "the rest is change to 0/0"
        );

        // Signed by exactly the spent inputs' payment keys, every signature valid.
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(hex::encode(*tx.hash()), result.tx_hash);
        let mut signers = BTreeSet::new();
        for w in tx.vkey_witnesses().iter() {
            let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
            let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
            assert!(PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)));
            signers.insert(hex::encode(pallas_crypto::hash::Hasher::<224>::hash(&key)));
        }
        let spent: BTreeSet<String> = tx
            .inputs()
            .iter()
            .map(|i| creds[&format!("{}#{}", hex::encode(*i.hash()), i.index())].clone())
            .collect();
        assert_eq!(signers, spent);

        // Only the tokens: the least ADA they need.
        let result = api::account_send(
            &account,
            send(account_utxos(&account), &to, Some("0"), vec![tusdm("1")]),
        )
        .unwrap();
        let paid = &result.payments[0];
        assert_eq!(Some(paid.lovelace.clone()), paid.minimum);
        let minimum: u64 = paid.lovelace.parse().unwrap();
        assert!(minimum > 1_000_000 && minimum < 2_000_000, "{minimum}");
        let outs = outputs(&result.tx_cbor);
        assert_eq!(outs.iter().find(|(a, _, _)| *a == to).unwrap().1, minimum);

        // Max: everything but the fee and what the change needs.
        let max =
            api::account_send(&account, send(account_utxos(&account), &to, None, vec![])).unwrap();
        assert!(max.max);
        assert_eq!(max.payments[0].minimum, None);
        assert_eq!(max.inputs, 6);
    }

    #[test]
    fn a_note_goes_on_the_send_and_the_keys_sign_it_there() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let to = theirs();
        let mut request = send(account_utxos(&account), &to, Some("3000000"), vec![]);
        request.note = Some("  Invoice 42  ".into());
        let result = api::account_send(&account, request).unwrap();
        assert_eq!(result.note.as_deref(), Some("Invoice 42"));

        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(hex::encode(*tx.hash()), result.tx_hash);
        assert!(tx.metadata().find(674).is_some(), "CIP-20's label");
        assert!(!tx.vkey_witnesses().is_empty());
        for w in tx.vkey_witnesses().iter() {
            let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
            let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
            assert!(
                PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)),
                "signed over the hash with the note in it"
            );
        }

        // No note, or only spaces: nothing is added.
        let mut request = send(account_utxos(&account), &to, Some("3000000"), vec![]);
        request.note = Some("   ".into());
        let result = api::account_send(&account, request).unwrap();
        assert_eq!(result.note, None);
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        assert!(
            MultiEraTx::decode(&bytes)
                .unwrap()
                .metadata()
                .find(674)
                .is_none()
        );

        // A note that can't go on a transaction is refused, in words: past 500
        // characters, what Activity keeps of one (chunk 51, gap-g8#3).
        let mut request = send(account_utxos(&account), &to, Some("3000000"), vec![]);
        request.note = Some("x".repeat(501));
        let e = api::account_send(&account, request)
            .err()
            .unwrap()
            .to_string();
        assert_eq!(e, "A note is at most 500 characters, not 501");
    }

    #[test]
    fn sends_to_several_addresses_in_one_payment() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let to = theirs();
        let home = account
            .base_address(true, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap();
        let mut request = send(
            account_utxos(&account),
            &to,
            Some("3000000"),
            vec![tusdm("400")],
        );
        request.payments.push(SendPayment {
            to: format!(" {to} "),
            recipient: None,
            lovelace: Some("0".into()),
            tokens: vec![tusdm("600")],
        });
        let result = api::account_send(&account, request).unwrap();
        assert!(!result.max);
        assert_eq!(result.payments.len(), 2);
        assert_eq!(result.payments[1].to, to, "trimmed");
        assert_eq!(
            result.payments[1].lovelace,
            result.payments[1].minimum.clone().unwrap()
        );
        // Both payments, in order, then the change to 0/0.
        let outs = outputs(&result.tx_cbor);
        let tusdm_key =
            "e675b46e4d2242c991a8932a99db3044e80515ae14b4c4ccf6b3f4c9.0014df10745553444d";
        assert_eq!(
            outs[0],
            (to.clone(), 3_000_000, vec![(tusdm_key.to_string(), 400)])
        );
        assert_eq!(outs[1].0, to);
        assert_eq!(outs[1].2, vec![(tusdm_key.to_string(), 600)]);
        assert!(outs[2..].iter().all(|(a, _, _)| *a == home));

        // Max is for one recipient; and there's a limit to how many.
        let mut two_max = send(account_utxos(&account), &to, None, vec![]);
        two_max.payments.push(two_max.payments[0].clone());
        let e = api::account_send(&account, two_max)
            .unwrap_err()
            .to_string();
        assert!(e.contains("Max pays a single recipient"), "{e}");
        let mut crowd = send(account_utxos(&account), &to, Some("2000000"), vec![]);
        crowd.payments = vec![crowd.payments[0].clone(); api::MAX_RECIPIENTS + 1];
        let e = api::account_send(&account, crowd).unwrap_err().to_string();
        assert!(e.contains("at most 100 recipients"), "{e}");
        let mut nobody = send(account_utxos(&account), &to, Some("2000000"), vec![]);
        nobody.payments.clear();
        let e = api::account_send(&account, nobody).unwrap_err().to_string();
        assert!(e.contains("someone to pay"), "{e}");
    }

    #[test]
    fn send_refuses_what_would_lose_money() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let err = |to: &str, lovelace: &str| {
            api::account_send(
                &account,
                send(account_utxos(&account), to, Some(lovelace), vec![]),
            )
            .unwrap_err()
            .to_string()
        };
        let contract = {
            let config = seedelf_core::constants::get_config(1, true).unwrap();
            seedelf_core::address::wallet_contract(true, config.contract.wallet_contract_hash)
                .to_bech32()
                .unwrap()
        };
        let mainnet = account
            .base_address(false, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap();
        let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
        for bad in [mainnet.as_str(), stake.as_str()] {
            assert!(
                err(bad, "2000000").contains("Payments go to an address on preprod"),
                "{bad}"
            );
        }
        assert!(err("nope", "2000000").contains("isn't a Cardano address"));
        // A Byron address isn't paid, said as it is (chunk 51, r2a#1; the
        // owner's call of 2026-11-18): "isn't a Cardano address" was false.
        assert_eq!(
            err(BYRON, "2000000"),
            "Seedelf Wallet can't pay a Byron address"
        );
        // The contract's own address is a script's: the ledger takes a
        // payment there, with no datum, so the wallet pays it and the screens
        // warn that anyone can take it (chunk 51, r2a#1, w1b#1).
        let paid = api::account_send(
            &account,
            send(account_utxos(&account), &contract, Some("2000000"), vec![]),
        )
        .unwrap();
        let out = outputs_with_datums(&paid.tx_cbor);
        assert_eq!(
            out.iter()
                .filter(|(a, ..)| *a == contract)
                .map(|(_, l, d)| (*l, *d))
                .collect::<Vec<_>>(),
            vec![(2_000_000, false)]
        );
        assert!(err(&theirs(), "999999999999999").contains("for this payment"));

        let mut moved = account_utxos(&account);
        moved[0].index += 1;
        let e = api::account_send(&account, send(moved, &theirs(), Some("2000000"), vec![]))
            .unwrap_err();
        assert!(
            e.to_string()
                .contains("is not under the account's payment key"),
            "{e}"
        );
        let e = api::account_send(
            &account,
            send(
                account_utxos(&account),
                &theirs(),
                Some("2000000"),
                vec![tusdm("0")],
            ),
        )
        .unwrap_err();
        assert!(e.to_string().contains("more than none"), "{e}");
    }

    #[test]
    fn sends_past_a_strangers_deep_utxos_at_the_account() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let home = account
            .base_address(true, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap();
        let cred = hex::encode(account.key_hash(Role::Receive, 0).unwrap());
        let deep_datum = crate::deep::row(
            0xd1,
            &home,
            &cred,
            1_500_000,
            &crate::deep::datum(200),
            "null",
        );
        let scripted = crate::deep::row(
            0xd2,
            &home,
            &cred,
            1_500_000,
            "null",
            &crate::deep::script(100_000),
        );
        // What `buildAccountSend` does with the worker's JSON.
        let request = |lovelace: Value, strangers: &[(&str, &str)]| -> SendRequest {
            let rows: Vec<Value> = account_utxos(&account)
                .iter()
                .map(|p| json!({ "utxo": p.utxo, "role": p.role, "index": p.index }))
                .chain(
                    strangers
                        .iter()
                        .map(|(name, _)| json!({ "utxo": name, "role": 0, "index": 0 })),
                )
                .collect();
            let request = json!({
                "network": "preprod",
                "params": params(),
                "utxos": rows,
                "payments": [{ "to": theirs(), "lovelace": lovelace, "tokens": [] }],
            });
            serde_json::from_str(&crate::deep::splice(&request, strangers)).unwrap()
        };

        let both = [
            ("datum", deep_datum.as_str()),
            ("script", scripted.as_str()),
        ];
        let result = api::account_send(&account, request(json!("3000000"), &both)).unwrap();
        assert_eq!(result.payments[0].lovelace, "3000000");

        // Max spends the deep datum's UTxO with the rest.
        let max = api::account_send(&account, request(Value::Null, &both[..1])).unwrap();
        assert!(max.max);
        assert_eq!(max.inputs, 7);
    }
}

mod mint {
    use pallas_crypto::hash::Hasher;
    use pallas_crypto::key::ed25519::{PublicKey, SecretKey, Signature};
    use pallas_traverse::MultiEraTx;
    use pallas_wallet::PrivateKey;
    use rand_core::OsRng;
    use seedelf_core::build;
    use seedelf_core::constants::COLLATERAL_HASH;
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_crypto::schnorr::random_scalar;
    use seedelf_koios::koios::UtxoResponse;
    use seedelf_wasm::api::{self, MintRequest, OutRef, SignRequest};
    use serde_json::{Value, json};

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// The 12-word phrase's synthetic contract UTxOs: 25 ADA, 3 ADA with a
    /// token, and one holding a seedelf.
    fn owned() -> Vec<UtxoResponse> {
        serde_json::from_value(
            fixture("../extension/tests/fixtures/owned-utxos.json")["owned_utxos"].clone(),
        )
        .unwrap()
    }

    /// The real preprod mint recorded by record-mint.mjs.
    fn recorded() -> Value {
        fixture("../extension/tests/fixtures/mint-preprod.json")
    }

    fn request(utxos: Vec<UtxoResponse>, label: &str) -> MintRequest {
        MintRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            utxos,
            label: label.into(),
            classes: Default::default(),
            seed: None,
            evaluation: None,
        }
    }

    fn spendable() -> Vec<UtxoResponse> {
        owned().into_iter().take(2).collect()
    }

    fn signer_of(sk: blstrs::Scalar, seed: &str) -> pallas_crypto::hash::Hash<28> {
        let seed: [u8; 32] = hex::decode(seed).unwrap().try_into().unwrap();
        Hasher::<224>::hash(api::one_time_key(&sk, &seed).public_key().as_ref())
    }

    fn signers(cbor_hex: &str) -> Vec<String> {
        build::required_signers(&hex::decode(cbor_hex).unwrap())
            .unwrap()
            .iter()
            .map(hex::encode)
            .collect()
    }

    #[test]
    fn builds_a_mint_measured_in_the_wallet_under_a_new_one_time_key() {
        // No draft leaves the wallet: its own evaluator measures the scripts.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let result = api::build_mint(sk, request(spendable(), "web-wallet")).unwrap();
        let one_time = hex::encode(signer_of(sk, &result.seed));
        assert_eq!(
            signers(&result.tx_cbor),
            vec![one_time, hex::encode(COLLATERAL_HASH)]
        );
        assert!(crate::covers(&result.tx_cbor, &spendable(), &params()));
        // Each build draws a new one-time key.
        let again = api::build_mint(sk, request(spendable(), "web-wallet")).unwrap();
        assert_ne!(again.seed, result.seed);
    }

    #[test]
    fn private_mint_keeps_the_larger_history_and_names_the_input_actually_spent() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut req = request(vec![], "history");
        for (hash, index, ada) in [("a1", 0, 4), ("a1", 1, 10), ("a2", 0, 6)] {
            let mut coin = owned().remove(0);
            coin.value = (ada * 1_000_000).to_string();
            coin.tx_hash = hash.repeat(32);
            coin.tx_index = index;
            req.classes.insert(
                format!("{}#{index}", coin.tx_hash),
                api::ClassIn {
                    id: format!("received:{}", coin.tx_hash),
                    origin: "received".into(),
                },
            );
            req.utxos.push(coin);
        }
        let coins = req.utxos.clone();
        let result = api::build_mint(sk, req).unwrap();
        assert_eq!(
            result.inputs,
            vec![OutRef {
                tx_hash: "a2".repeat(32),
                tx_index: 0
            }]
        );
        assert_eq!(
            result.token_name,
            format!("5eed0e1f{}00{}", hex::encode("history"), "a2".repeat(32))[..64]
        );
        assert!(result.classes_mixed.is_empty());
        assert_eq!(
            result.lovelace.parse::<u64>().unwrap()
                + result.fee.total.parse::<u64>().unwrap()
                + result.change_lovelace.parse::<u64>().unwrap(),
            6_000_000
        );
        assert!(crate::covers(&result.tx_cbor, &coins, &params()));
        let bytes = hex::decode(result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(tx.inputs().len(), 1);
        assert_eq!(hex::encode(tx.inputs()[0].hash()), "a2".repeat(32));
    }

    #[test]
    fn drafts_and_finishes_a_mint_under_one_one_time_key() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let draft = api::draft_mint(sk, request(spendable(), "web-wallet")).unwrap();
        assert_eq!(draft.seed.len(), 64);
        // The 25 ADA UTxO pays alone: pure ADA, largest first.
        assert_eq!(
            draft.inputs,
            vec![OutRef {
                tx_hash: "a1".repeat(32),
                tx_index: 0
            }]
        );
        let one_time = hex::encode(signer_of(sk, &draft.seed));
        assert_eq!(
            signers(&draft.draft_cbor),
            vec![one_time.clone(), hex::encode(COLLATERAL_HASH)]
        );

        let mut finish = request(spendable(), "web-wallet");
        finish.seed = Some(draft.seed.clone());
        finish.evaluation = Some(recorded()["evaluation"].clone());
        let result = api::finish_mint(sk, finish).unwrap();
        assert_eq!(result.seed, draft.seed);
        assert_eq!(result.inputs, draft.inputs);
        assert_eq!(
            result.token_name,
            format!("5eed0e1f{}00{}", hex::encode("web-wallet"), "a1".repeat(32))[..64]
        );
        assert_eq!(signers(&result.tx_cbor), signers(&draft.draft_cbor));
        let tx = MultiEraTx::decode(&hex::decode(&result.tx_cbor).unwrap())
            .unwrap()
            .hash();
        assert_eq!(hex::encode(tx), result.tx_hash);
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(fee % 2, 0);
        assert_eq!(
            fee,
            [
                &result.fee.size,
                &result.fee.compute,
                &result.fee.script_reference
            ]
            .iter()
            .map(|p| p.parse::<u64>().unwrap())
            .sum::<u64>()
        );
        assert_eq!(result.change_outputs, 1);
        assert_eq!(
            25_000_000 - result.lovelace.parse::<u64>().unwrap() - fee,
            result.change_lovelace.parse::<u64>().unwrap()
        );

        // Another seed is another one-time key.
        let mut other = request(spendable(), "web-wallet");
        other.seed = Some("11".repeat(32));
        other.evaluation = Some(recorded()["evaluation"].clone());
        let other = api::finish_mint(sk, other).unwrap();
        assert_ne!(signers(&other.tx_cbor)[0], one_time);
    }

    fn finished(sk: blstrs::Scalar) -> api::MintResult {
        let mut finish = request(spendable(), "");
        finish.seed = Some("42".repeat(32));
        finish.evaluation = Some(recorded()["evaluation"].clone());
        api::finish_mint(sk, finish).unwrap()
    }

    /// giveme.my's answer: a witness set whose last 64 bytes are the signature.
    fn witness(key: &PublicKey, signature: &Signature) -> Value {
        json!({"witness": format!("a10081825820{}5840{}", hex::encode(key), hex::encode(signature))})
    }

    #[test]
    fn signs_once_the_collateral_signature_checks_out() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let result = finished(sk);
        let hash: [u8; 32] = hex::decode(&result.tx_hash).unwrap().try_into().unwrap();
        let stand_in = PrivateKey::from(SecretKey::new(OsRng));
        let answer = witness(&stand_in.public_key(), &stand_in.sign(hash));
        let sign = |collateral: Value, seed: &str| SignRequest {
            tx_cbor: result.tx_cbor.clone(),
            seed: seed.into(),
            collateral,
        };

        let signed = api::sign_with_collateral_key(
            sk,
            sign(answer.clone(), &result.seed),
            stand_in.public_key(),
        )
        .unwrap();
        assert_eq!(signed.tx_hash, result.tx_hash);
        let bytes = hex::decode(&signed.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(
            hex::encode(tx.hash()),
            result.tx_hash,
            "the body is untouched"
        );
        let mut keys = Vec::new();
        for w in tx.vkey_witnesses() {
            let key = PublicKey::from(<[u8; 32]>::try_from(w.vkey.to_vec()).unwrap());
            let sig = Signature::from(<[u8; 64]>::try_from(w.signature.to_vec()).unwrap());
            assert!(key.verify(tx.hash(), &sig), "every signature verifies");
            keys.push(hex::encode(Hasher::<224>::hash(key.as_ref())));
        }
        keys.sort();
        let mut want = vec![
            hex::encode(signer_of(sk, &result.seed)),
            hex::encode(Hasher::<224>::hash(stand_in.public_key().as_ref())),
        ];
        want.sort();
        assert_eq!(keys, want, "the one-time key and the collateral key signed");

        // Against giveme.my's real key, that signature is refused.
        let e = api::sign_script_spend(sk, sign(answer.clone(), &result.seed)).unwrap_err();
        assert!(
            e.to_string().contains("doesn't match this transaction"),
            "{e}"
        );
        // giveme.my refusing to sign (its real answer to an unknown input): no witness, so nothing is signed, and
        // the answer's own words aren't shown. Whoever answers at giveme.my's name chooses them, and the extension
        // says a refusal itself, by its status (collateral.ts; 1.11.0's release review, its last look, F5).
        let e = api::sign_script_spend(
            sk,
            sign(recorded()["collateral"]["answer"].clone(), &result.seed),
        )
        .unwrap_err();
        assert!(e.to_string().contains("isn't its signature"), "{e}");
        assert!(
            !e.to_string().contains("Transaction Fails Validation"),
            "{e}"
        );
        // The wrong seed is the wrong one-time key.
        let e = api::sign_with_collateral_key(
            sk,
            sign(answer.clone(), &"00".repeat(32)),
            stand_in.public_key(),
        )
        .unwrap_err();
        assert!(
            e.to_string()
                .contains("wasn't built with that one-time key"),
            "{e}"
        );
        // So is another wallet's key with the right seed.
        let e = api::sign_with_collateral_key(
            random_scalar(),
            sign(answer, &result.seed),
            stand_in.public_key(),
        )
        .unwrap_err();
        assert!(
            e.to_string()
                .contains("wasn't built with that one-time key"),
            "{e}"
        );
    }

    #[test]
    fn refuses_what_it_must_not_spend_or_write() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let err = |r: anyhow::Result<api::SpendDraft>| r.unwrap_err().to_string();

        // The UTxO holding a seedelf.
        assert!(err(api::draft_mint(sk, request(owned(), ""))).contains("holds a Seedelf"));
        // Someone else's UTxO: real contract UTxOs from preprod.
        let theirs: Vec<UtxoResponse> = serde_json::from_value(
            fixture("../extension/tests/fixtures/koios-preprod.json")["contract_utxos"].clone(),
        )
        .unwrap();
        let mut utxos = spendable();
        utxos.push(theirs[0].clone());
        assert!(err(api::draft_mint(sk, request(utxos, ""))).contains("isn't this wallet's"));
        assert!(
            err(api::draft_mint(random_scalar(), request(spendable(), "")))
                .contains("isn't this wallet's")
        );

        // Labels: at most 15 characters of printable ASCII.
        assert!(api::draft_mint(sk, request(spendable(), "fifteen chars!!")).is_ok());
        assert!(
            err(api::draft_mint(
                sk,
                request(spendable(), "sixteen chars!!!")
            ))
            .contains("at most 15")
        );
        assert!(err(api::draft_mint(sk, request(spendable(), "héllo"))).contains("not 'é'"));
        assert!(err(api::draft_mint(sk, request(spendable(), "tab\there"))).contains("ASCII"));

        let mut r = request(spendable(), "");
        r.network = "testnet".into();
        assert!(err(api::draft_mint(sk, r)).contains("unknown network"));
        assert!(err(api::draft_mint(sk, request(Vec::new(), ""))).contains("Not enough ADA"));

        // Finishing needs the draft's seed and Ogmios's answer, and says why the scripts refused.
        let finish = |seed: Option<&str>, evaluation: Option<Value>| {
            let mut r = request(spendable(), "");
            r.seed = seed.map(String::from);
            r.evaluation = evaluation;
            api::finish_mint(sk, r).unwrap_err().to_string()
        };
        assert!(finish(None, Some(recorded()["evaluation"].clone())).contains("seed"));
        assert!(finish(Some("ab"), Some(recorded()["evaluation"].clone())).contains("32 bytes"));
        assert!(finish(Some(&"ab".repeat(32)), None).contains("evaluation"));
        let failure = fixture("../../seedelf-core/tests/fixtures/ogmios/script_failure.json");
        assert!(finish(Some(&"ab".repeat(32)), Some(failure)).contains("refused this transaction"));
    }

    #[test]
    fn one_time_keys_are_new_per_seed_and_bound_to_the_wallet() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let key = |sk, seed: u8| hex::encode(api::one_time_key(&sk, &[seed; 32]).public_key());
        assert_eq!(key(sk, 1), key(sk, 1));
        assert_ne!(key(sk, 1), key(sk, 2));
        assert_ne!(key(sk, 1), key(random_scalar(), 1));
    }
}

mod account_mint {
    use std::collections::{BTreeSet, HashMap};

    use pallas_crypto::key::ed25519::{PublicKey, Signature};
    use pallas_traverse::MultiEraTx;
    use seedelf_crypto::cardano::{CardanoAccount, Role};
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_wasm::api::{self, AccountMintRequest, PathedUtxo};
    use serde_json::Value;

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    /// The 12-word phrase's recorded preprod account UTxOs, each with its path.
    fn account_utxos(account: &CardanoAccount) -> Vec<PathedUtxo> {
        let doc = fixture("../extension/tests/fixtures/koios-preprod.json");
        let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
        let mut paths = HashMap::new();
        for role in [Role::Receive, Role::Change] {
            for index in 0..20 {
                let addr = account
                    .base_address(true, role, index)
                    .unwrap()
                    .to_bech32()
                    .unwrap();
                paths.insert(addr, (role as u32, index));
            }
        }
        doc["accounts"][&stake]["account_utxos"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| {
                let (role, index) = *paths.get(row["address"].as_str().unwrap())?;
                Some(PathedUtxo {
                    utxo: serde_json::from_value(row.clone()).unwrap(),
                    role,
                    index,
                })
            })
            .collect()
    }

    fn request(
        utxos: Vec<PathedUtxo>,
        label: &str,
        evaluation: Option<Value>,
    ) -> AccountMintRequest {
        AccountMintRequest {
            network: "preprod".into(),
            params: fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone(),
            utxos,
            collateral: None,
            label: label.into(),
            evaluation,
            withdrawal: None,
            invalid_hereafter: None,
        }
    }

    fn evaluation() -> Value {
        fixture("../../seedelf-core/tests/fixtures/ogmios/account_mint.json")
    }

    #[test]
    fn signs_an_account_paid_mint_with_exactly_the_keys_it_spends() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let utxos = account_utxos(&account);
        let creds: HashMap<String, String> = utxos
            .iter()
            .map(|p| {
                (
                    format!("{}#{}", p.utxo.tx_hash, p.utxo.tx_index),
                    p.utxo.payment_cred.clone(),
                )
            })
            .collect();

        let draft = api::draft_account_mint(
            &account,
            sk,
            request(account_utxos(&account), "first", None),
        )
        .unwrap();
        let result =
            api::finish_account_mint(&account, sk, request(utxos, "first", Some(evaluation())))
                .unwrap();
        assert_eq!(result.inputs, draft.inputs);
        assert_eq!(result.collateral, draft.collateral);
        assert!(
            result
                .token_name
                .starts_with(&format!("5eed0e1f{}", hex::encode("first")))
        );
        assert_eq!(result.lovelace, "1749860");

        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(hex::encode(*tx.hash()), result.tx_hash);
        assert_eq!(tx.fee().unwrap().to_string(), result.fee.total);

        // Every witness verifies, and they come from exactly the inputs' and the collateral's keys.
        let mut signers = BTreeSet::new();
        for w in tx.vkey_witnesses() {
            let key = PublicKey::from(<[u8; 32]>::try_from(w.vkey.to_vec()).unwrap());
            let sig = Signature::from(<[u8; 64]>::try_from(w.signature.to_vec()).unwrap());
            assert!(key.verify(tx.hash(), &sig), "signature verifies");
            signers.insert(hex::encode(pallas_crypto::hash::Hasher::<224>::hash(
                key.as_ref(),
            )));
        }
        let spent: BTreeSet<String> = tx
            .inputs()
            .iter()
            .chain(tx.collateral().iter())
            .map(|i| creds[&format!("{}#{}", hex::encode(*i.hash()), i.index())].clone())
            .collect();
        assert_eq!(signers, spent);
        assert_eq!(tx.vkey_witnesses().len(), spent.len());
        assert!(tx.required_signers().is_empty());
    }

    #[test]
    fn puts_up_the_collateral_set_aside_and_signs_for_it() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut utxos = account_utxos(&account);
        let set_aside = utxos.pop().unwrap();
        let out_ref = |p: &PathedUtxo| (p.utxo.tx_hash.clone(), p.utxo.tx_index);
        let with =
            |utxos: Vec<PathedUtxo>, collateral: PathedUtxo, evaluation| AccountMintRequest {
                collateral: Some(collateral),
                ..request(utxos, "first", evaluation)
            };

        let result = api::finish_account_mint(
            &account,
            sk,
            with(utxos, set_aside.clone(), Some(evaluation())),
        )
        .unwrap();
        let expected = out_ref(&set_aside);
        assert_eq!(
            (
                result.collateral.tx_hash.clone(),
                result.collateral.tx_index
            ),
            expected
        );
        assert!(
            result
                .inputs
                .iter()
                .all(|i| (i.tx_hash.clone(), i.tx_index) != expected)
        );
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let signers: BTreeSet<String> = tx
            .vkey_witnesses()
            .iter()
            .map(|w| hex::encode(pallas_crypto::hash::Hasher::<224>::hash(&w.vkey.to_vec())))
            .collect();
        assert!(
            signers.contains(&set_aside.utxo.payment_cred),
            "the collateral's key signs"
        );

        // A collateral that isn't the account's is refused, like any UTxO.
        let mut moved = set_aside.clone();
        moved.index += 1;
        let e = api::draft_account_mint(&account, sk, with(account_utxos(&account), moved, None))
            .unwrap_err();
        assert!(
            e.to_string()
                .contains("is not under the account's payment key"),
            "{e}"
        );
    }

    #[test]
    fn refuses_what_it_must_not_sign_or_write() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let err = |r: anyhow::Result<api::AccountMintDraft>| r.unwrap_err().to_string();

        let mut moved = account_utxos(&account);
        moved[0].index += 1;
        assert!(
            err(api::draft_account_mint(
                &account,
                sk,
                request(moved, "", None)
            ))
            .contains("is not under the account's payment key")
        );
        assert!(
            err(api::draft_account_mint(
                &account,
                sk,
                request(account_utxos(&account), "sixteen chars!!!", None)
            ))
            .contains("at most 15")
        );
        assert!(
            err(api::draft_account_mint(
                &account,
                sk,
                request(Vec::new(), "", None)
            ))
            .contains("nothing in the Cardano account")
        );
        let e = api::finish_account_mint(&account, sk, request(account_utxos(&account), "", None))
            .unwrap_err();
        assert!(e.to_string().contains("evaluation"));
        let failure = fixture("../../seedelf-core/tests/fixtures/ogmios/script_failure.json");
        let e = api::finish_account_mint(
            &account,
            sk,
            request(account_utxos(&account), "", Some(failure)),
        )
        .unwrap_err();
        assert!(e.to_string().contains("refused this transaction"));
    }
}

mod transfer {
    use pallas_crypto::hash::Hasher;
    use pallas_primitives::alonzo::{Constr, MaybeIndefArray, PlutusData};
    use pallas_primitives::conway::DatumOption;
    use pallas_traverse::MultiEraTx;
    use seedelf_core::build;
    use seedelf_core::constants::COLLATERAL_HASH;
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_crypto::register::Register;
    use seedelf_crypto::schnorr::random_scalar;
    use seedelf_koios::koios::{InlineDatum, UtxoResponse};
    use seedelf_wasm::api::{self, SeedelfPayment, TokenAmount, TransferRequest};
    use serde_json::{Value, json};

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// The 12-word phrase's synthetic contract UTxOs: 25 ADA, 3 ADA with
    /// 1,234.56 tUSDM, and one holding its own seedelf.
    fn owned() -> Vec<UtxoResponse> {
        serde_json::from_value(
            fixture("../extension/tests/fixtures/owned-utxos.json")["owned_utxos"].clone(),
        )
        .unwrap()
    }

    fn spendable() -> Vec<UtxoResponse> {
        owned().into_iter().take(2).collect()
    }

    /// A real preprod transfer, recorded by record-transfer.mjs.
    fn recorded() -> Value {
        fixture("../extension/tests/fixtures/transfer-preprod.json")
    }

    /// The recorded request: 5 ADA and 1 tUSDM to a live preprod seedelf.
    fn request() -> TransferRequest {
        let r = recorded();
        TransferRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            utxos: spendable(),
            payments: vec![SeedelfPayment {
                to: r["to"].as_str().unwrap().into(),
                recipient: serde_json::from_value(r["recipient"].clone()).unwrap(),
                lovelace: Some(r["lovelace"].as_str().unwrap().into()),
                tokens: serde_json::from_value(r["tokens"].clone()).unwrap(),
            }],
            classes: Default::default(),
            carry: false,
            most: false,
            seed: None,
            evaluation: None,
        }
    }

    /// The recorded recipient: a live preprod Seedelf's name, and its UTxO.
    fn their_name() -> String {
        request().payments[0].to.clone()
    }

    fn their_utxo() -> UtxoResponse {
        request().payments[0].recipient.clone()
    }

    #[test]
    fn an_amount_too_many_utxos_pay_goes_in_parts_the_tokens_in_the_first() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        let token = owned().into_iter().nth(1).unwrap();
        let mut utxos: Vec<UtxoResponse> = (0..40u64)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..base.clone()
            })
            .collect();
        utxos.push(token.clone());
        let mut r = request();
        r.utxos = utxos;
        r.payments[0].lovelace = Some("600000000".into());
        let e = api::build_transfer(sk, r.clone()).err().unwrap();
        assert!(build::is_too_many(&e), "{e}");
        let parts = api::build_transfer_parts(sk, r).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, 600_000_000);
        // The token goes in the first, from the UTxO holding it, with all the ADA of the largest beside it; the
        // others pay ADA alone.
        let first = &parts[0];
        assert_eq!(first.payments[0].tokens, request().payments[0].tokens);
        assert!(first.inputs.iter().any(|i| i.tx_hash == token.tx_hash));
        assert_eq!(first.inputs.len(), api::MAX_WITHDRAW_UTXOS);
        // What stays is the token not sent, with the least ADA it needs.
        assert_eq!(first.change_lovelace, first.change_minimum);
        assert!(parts[1..].iter().all(|p| p.payments[0].tokens.is_empty()));
        assert!(
            parts
                .iter()
                .all(|p| p.inputs.len() <= api::MAX_WITHDRAW_UTXOS)
        );
    }

    #[test]
    fn all_of_a_token_in_more_utxos_than_one_transaction_spends_goes_to_a_seedelf_in_parts() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let token = owned().into_iter().nth(1).unwrap();
        let held = token.asset_list.clone().unwrap()[0].clone();
        let mut r = request();
        r.utxos = (0..30u64)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..token.clone()
            })
            .collect();
        let all = (held.quantity.parse::<u128>().unwrap() * 30).to_string();
        r.payments[0].lovelace = Some("0".into());
        r.payments[0].tokens = vec![TokenAmount {
            policy_id: held.policy_id.clone(),
            asset_name: held.asset_name.clone(),
            quantity: all.clone(),
        }];
        let parts = api::build_transfer_parts(sk, r.clone()).unwrap();
        assert_eq!(
            parts.iter().map(|p| p.inputs.len()).collect::<Vec<_>>(),
            vec![20, 10]
        );
        let sent: u128 = parts
            .iter()
            .flat_map(|p| p.payments[0].tokens.iter())
            .map(|t| t.quantity.parse::<u128>().unwrap())
            .sum();
        assert_eq!(sent.to_string(), all);
        // Max with it too: every UTxO, the token in the parts that hold it.
        r.payments[0].lovelace = None;
        let parts = api::build_transfer_parts(sk, r).unwrap();
        assert_eq!(parts.iter().map(|p| p.inputs.len()).sum::<usize>(), 30);
        let sent: u128 = parts
            .iter()
            .flat_map(|p| p.payments[0].tokens.iter())
            .map(|t| t.quantity.parse::<u128>().unwrap())
            .sum();
        assert_eq!(sent.to_string(), all);
    }

    /// Chunk 52, l6words#1's code option: a payment in parts takes the UTxOs holding a token it sends by the box rule
    /// too, as one transaction does: a box a mix moved first, then a plain one, then one of unknown making, before how
    /// much each holds. 30 boxes back from Lovejoin holding the token alike, in the balance's order 10 of unknown making,
    /// 10 plain, 10 a mix moved. A Send of 25 boxes' worth goes in parts, which spend the 20 whose making the wallet
    /// knows and 5 of unknown making, the fewest that hold the rest; by how much each holds, 10 of unknown making went.
    #[test]
    fn a_token_sent_in_parts_comes_from_boxes_a_mix_moved_before_those_of_unknown_making() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let token = owned().into_iter().nth(1).unwrap();
        let held = token.asset_list.clone().unwrap()[0].clone();
        let mut r = request();
        r.utxos = (0..30u64)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..token.clone()
            })
            .collect();
        let kind = |i: usize| ["unknown", "plain", "mixed"][i / 10];
        r.classes = r
            .utxos
            .iter()
            .enumerate()
            .map(|(i, u)| {
                let (id, origin) = match kind(i) {
                    "unknown" => (format!("box:{0}+unknown:{0}", u.tx_hash), "lovejoin"),
                    "plain" => (format!("box:{}", u.tx_hash), "lovejoin"),
                    _ => (format!("box:{}", u.tx_hash), "mixed"),
                };
                (
                    format!("{}#{}", u.tx_hash, u.tx_index),
                    api::ClassIn {
                        id,
                        origin: origin.into(),
                    },
                )
            })
            .collect();
        let each: u128 = held.quantity.parse().unwrap();
        r.payments[0].lovelace = Some("0".into());
        r.payments[0].tokens = vec![TokenAmount {
            policy_id: held.policy_id.clone(),
            asset_name: held.asset_name.clone(),
            quantity: (each * 25).to_string(),
        }];
        let parts = api::build_transfer_parts(sk, r.clone()).unwrap();
        assert!(parts.len() > 1, "{} parts", parts.len());
        let spent = |what: &str| {
            parts
                .iter()
                .flat_map(|p| p.inputs.iter())
                .filter(|o| {
                    r.utxos
                        .iter()
                        .position(|u| u.tx_hash == o.tx_hash && u.tx_index == o.tx_index)
                        .is_some_and(|i| kind(i) == what)
                })
                .count()
        };
        assert_eq!(
            (spent("mixed"), spent("plain"), spent("unknown")),
            (10, 10, 5)
        );
    }

    #[test]
    fn max_to_a_seedelf_takes_every_utxo_in_parts_the_tokens_in_the_first() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        let mut r = request();
        r.utxos = (0..25u64)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..base.clone()
            })
            .chain(owned().into_iter().nth(1))
            .collect();
        r.payments[0].lovelace = None;
        let parts = api::build_transfer_parts(sk, r).unwrap();
        assert_eq!(parts.iter().map(|p| p.inputs.len()).sum::<usize>(), 26);
        assert_eq!(parts.last().unwrap().left, 0);
        assert_eq!(parts[0].payments[0].tokens, request().payments[0].tokens);
        assert!(parts[1..].iter().all(|p| p.payments[0].tokens.is_empty()));
    }

    /// The recorded recipient's UTxO, but under `register`.
    fn under(register: &Register) -> UtxoResponse {
        let mut utxo = their_utxo();
        utxo.inline_datum = Some(InlineDatum {
            bytes: hex::encode(register.to_vec().unwrap()),
            value: json!({"constructor": 0, "fields": [
                {"bytes": register.generator}, {"bytes": register.public_value}]}),
        });
        utxo
    }

    fn finish(sk: blstrs::Scalar, mut r: TransferRequest) -> api::TransferResult {
        r.seed = Some("42".repeat(32));
        r.evaluation = Some(recorded()["evaluation"].clone());
        api::finish_transfer(sk, r).unwrap()
    }

    fn register_from(datum: DatumOption) -> Register {
        let DatumOption::Data(data) = datum else {
            panic!("an inline datum")
        };
        let PlutusData::Constr(Constr { fields, .. }) = &data.0 else {
            panic!("a register is a constructor")
        };
        let fields = match fields {
            MaybeIndefArray::Def(v) | MaybeIndefArray::Indef(v) => v,
        };
        let bytes = |d: &PlutusData| match d {
            PlutusData::BoundedBytes(b) => hex::encode(b.as_slice()),
            _ => panic!("a point is bytes"),
        };
        Register::new(bytes(&fields[0]), bytes(&fields[1]))
    }

    /// Each output's register, lovelace and token count.
    fn outputs(tx_cbor: &str) -> Vec<(Register, u64, usize)> {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        tx.outputs()
            .iter()
            .map(|o| {
                let tokens = o.value().assets().iter().map(|p| p.assets().len()).sum();
                (
                    register_from(o.datum().unwrap().into()),
                    o.value().coin(),
                    tokens,
                )
            })
            .collect()
    }

    #[test]
    fn builds_a_transfer_measured_in_the_wallet_as_the_chain_did() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let result = api::build_transfer(sk, request()).unwrap();
        // The recorded preprod transfer's fee: the wallet's evaluator costs
        // its scripts as the network's did. The scripts see the signers sorted
        // by hash, and the wallet script looks for the one-time key's among
        // them: when that random hash sorts before giveme.my's, as the recorded
        // one didn't, it's found a step sooner and costs a little less.
        let seed: [u8; 32] = hex::decode(&result.seed).unwrap().try_into().unwrap();
        let one_time = Hasher::<224>::hash(api::one_time_key(&sk, &seed).public_key().as_ref());
        let fee: u64 = result.fee.total.parse().unwrap();
        let recorded_fee: u64 = recorded()["final"]["fee"]["total"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        if *one_time > COLLATERAL_HASH {
            assert_eq!(fee, recorded_fee);
        } else {
            assert!(
                fee < recorded_fee && recorded_fee - fee < 1_000,
                "fee {fee}"
            );
        }
        assert!(crate::covers(&result.tx_cbor, &request().utxos, &params()));
    }

    #[test]
    fn drafts_and_finishes_a_transfer_to_a_real_seedelf() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let draft = api::draft_transfer(sk, request()).unwrap();
        // The tUSDM UTxO first, then the 25 ADA one, as recorded.
        assert_eq!(
            serde_json::to_value(&draft.inputs).unwrap(),
            recorded()["draft"]["inputs"]
        );
        let seed: [u8; 32] = hex::decode(&draft.seed).unwrap().try_into().unwrap();
        let one_time = Hasher::<224>::hash(api::one_time_key(&sk, &seed).public_key().as_ref());
        let signers: Vec<_> = build::required_signers(&hex::decode(&draft.draft_cbor).unwrap())
            .unwrap()
            .into_iter()
            .map(hex::encode)
            .collect();
        assert_eq!(
            signers,
            vec![hex::encode(one_time), hex::encode(COLLATERAL_HASH)]
        );

        let result = finish(sk, request());
        let final_ = &recorded()["final"];
        assert!(!result.payments[0].to_self);
        assert_eq!(result.payments[0].to, final_["to"].as_str().unwrap());
        assert_eq!(result.payments[0].lovelace, "5000000");
        assert_eq!(
            result.payments[0].tokens,
            vec![TokenAmount {
                policy_id: "c0".repeat(28),
                asset_name: hex::encode("tUSDM"),
                quantity: "1000000".into(),
            }]
        );
        // The same size and budgets as the recorded transaction: the same fee.
        assert_eq!(result.fee.total, final_["fee"]["total"].as_str().unwrap());
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(
            result.change_lovelace.parse::<u64>().unwrap(),
            28_000_000 - 5_000_000 - fee
        );
        assert_eq!((result.change_tokens, result.change_outputs), (1, 1));

        // The payment is a new copy of the recipient's register, never the one found.
        let found = register_from_utxo(&their_utxo());
        // The two outputs go in a random order: the change is the one that's ours.
        let outs = outputs(&result.tx_cbor);
        assert_eq!(outs.len(), 2);
        let (ours, theirs): (Vec<_>, Vec<_>) = outs.iter().partition(|o| o.0.is_owned(sk).unwrap());
        assert_eq!((ours.len(), theirs.len()), (1, 1), "the change is ours");
        let (paid, lovelace, tokens) = theirs[0];
        assert!(build::is_payable(paid));
        assert_ne!(paid, &found);
        assert_ne!(paid.generator, found.generator);
        assert_eq!((*lovelace, *tokens), (5_000_000, 1));
        assert!(!result.tx_cbor.contains(&found.public_value));
    }

    #[test]
    fn a_short_amount_goes_up_to_the_least_the_payment_needs() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        // "0" with a token: only the ADA the token needs.
        for asked in ["0", "1000000"] {
            let mut r = request();
            r.payments[0].lovelace = Some(asked.into());
            let result = finish(sk, r);
            let minimum: u64 = result.payments[0]
                .minimum
                .as_deref()
                .unwrap()
                .parse()
                .unwrap();
            assert!(minimum > 1_000_000 && minimum < 2_000_000, "{minimum}");
            assert_eq!(
                Some(&result.payments[0].lovelace),
                result.payments[0].minimum.as_ref(),
                "{asked} goes up to the minimum"
            );
            let paid = outputs(&result.tx_cbor)
                .into_iter()
                .find(|o| !o.0.is_owned(sk).unwrap())
                .unwrap();
            assert_eq!(paid.1, minimum);
        }
        // More than the minimum is paid as asked.
        let result = finish(sk, request());
        assert_eq!(result.payments[0].lovelace, "5000000");
        assert!(
            result.payments[0]
                .minimum
                .as_deref()
                .unwrap()
                .parse::<u64>()
                .unwrap()
                < 5_000_000
        );
    }

    fn register_from_utxo(utxo: &UtxoResponse) -> Register {
        let fields = &utxo.inline_datum.as_ref().unwrap().value["fields"];
        Register::new(
            fields[0]["bytes"].as_str().unwrap().into(),
            fields[1]["bytes"].as_str().unwrap().into(),
        )
    }

    #[test]
    fn pays_whoever_owns_the_register_and_flags_your_own() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();

        // Someone whose key we know: the payment is theirs, not ours.
        let bob = random_scalar();
        let mut r = request();
        r.payments[0].recipient = under(&Register::create(bob).unwrap().rerandomize().unwrap());
        let result = finish(sk, r);
        assert!(!result.payments[0].to_self);
        let outs = outputs(&result.tx_cbor);
        let paid: Vec<_> = outs.iter().filter(|o| o.0.is_owned(bob).unwrap()).collect();
        assert_eq!(paid.len(), 1);
        assert!(!paid[0].0.is_owned(sk).unwrap());

        // Your own seedelf: allowed, flagged, and the payment comes back.
        let mine = owned().pop().unwrap();
        let mut r = request();
        r.payments[0].to = mine.asset_list.as_ref().unwrap()[0].asset_name.clone();
        r.payments[0].recipient = mine;
        let result = finish(sk, r);
        assert!(result.payments[0].to_self);
        assert!(
            outputs(&result.tx_cbor)
                .iter()
                .all(|o| o.0.is_owned(sk).unwrap())
        );
    }

    #[test]
    fn pays_several_seedelfs_in_one_transfer() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let bob = random_scalar();
        let mut r = request();
        let mut second = r.payments[0].clone();
        second.recipient = under(&Register::create(bob).unwrap().rerandomize().unwrap());
        second.lovelace = Some("2000000".into());
        second.tokens = vec![];
        r.payments.push(second);
        let result = finish(sk, r);
        assert_eq!(result.payments.len(), 2);
        assert_eq!(result.payments[1].lovelace, "2000000");
        assert!(!result.payments[1].to_self);
        // Each Seedelf as asked, under a fresh copy of its register, and our
        // change, in a random order.
        let outs = outputs(&result.tx_cbor);
        let first: Vec<_> = outs
            .iter()
            .filter(|o| !o.0.is_owned(bob).unwrap() && !o.0.is_owned(sk).unwrap())
            .collect();
        assert_eq!(first.len(), 1);
        assert_eq!((first[0].1, first[0].2), (5_000_000, 1));
        let to_bob: Vec<_> = outs.iter().filter(|o| o.0.is_owned(bob).unwrap()).collect();
        assert_eq!(to_bob.len(), 1);
        assert_eq!((to_bob[0].1, to_bob[0].2), (2_000_000, 0));
        assert_eq!(
            outs.iter().filter(|o| o.0.is_owned(sk).unwrap()).count(),
            outs.len() - 2,
            "the change is ours"
        );

        let mut crowd = request();
        crowd.payments = vec![crowd.payments[0].clone(); api::MAX_RECIPIENTS + 1];
        let e = api::draft_transfer(sk, crowd).unwrap_err().to_string();
        assert!(e.contains("at most 100 recipients"), "{e}");
        let mut none = request();
        none.payments.clear();
        let e = api::draft_transfer(sk, none).unwrap_err().to_string();
        assert!(e.contains("someone to pay"), "{e}");
    }

    /// Max to the recorded Seedelf, sending `tokens`.
    fn max(tokens: Vec<TokenAmount>) -> TransferRequest {
        let mut r = request();
        r.payments[0].lovelace = None;
        r.payments[0].tokens = tokens;
        r
    }

    #[test]
    fn max_pays_everything_but_the_fee_and_what_the_tokens_kept_need() {
        // Blind test T05's balance: 25 ₳, and 3 ₳ holding 1,234.56 tUSDM.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let result = api::build_transfer(sk, max(vec![])).unwrap();
        assert!(result.max);
        assert_eq!((result.inputs.len(), result.left), (2, 0));
        let fee: u64 = result.fee.total.parse().unwrap();
        let kept: u64 = result.change_lovelace.parse().unwrap();
        // The token stays, with exactly the least ADA it needs: what a shortfall says must stay.
        assert_eq!(result.change_minimum, result.change_lovelace);
        assert!(kept > 1_000_000 && kept < 2_000_000, "{kept}");
        assert_eq!((result.change_tokens, result.change_outputs), (1, 1));
        let [paid] = result.payments.as_slice() else {
            panic!("one payment")
        };
        assert_eq!(paid.lovelace, (28_000_000 - fee - kept).to_string());
        assert_eq!((paid.minimum.as_ref(), paid.tokens.len()), (None, 0));
        let outs = outputs(&result.tx_cbor);
        let (ours, theirs): (Vec<_>, Vec<_>) = outs.iter().partition(|o| o.0.is_owned(sk).unwrap());
        assert_eq!((ours[0].1, ours[0].2), (kept, 1));
        assert_eq!((theirs[0].1, theirs[0].2), (28_000_000 - fee - kept, 0));
        assert!(crate::covers(&result.tx_cbor, &request().utxos, &params()));

        // The token sent too: all of it goes, and nothing stays.
        let all = vec![TokenAmount {
            policy_id: "c0".repeat(28),
            asset_name: hex::encode("tUSDM"),
            quantity: "1234560000".into(),
        }];
        let result = api::build_transfer(sk, max(all.clone())).unwrap();
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(result.payments[0].lovelace, (28_000_000 - fee).to_string());
        assert_eq!(result.payments[0].tokens, all);
        assert_eq!(
            (result.change_lovelace.as_str(), result.change_outputs),
            ("0", 0)
        );
        // Nothing stays, but what could: an output of ADA alone.
        let alone: u64 = result.change_minimum.parse().unwrap();
        assert!(alone > 1_000_000 && alone < kept, "{alone}");

        // Max is for one Seedelf.
        let mut two = max(vec![]);
        two.payments.push(request().payments[0].clone());
        let e = api::build_transfer(sk, two).unwrap_err().to_string();
        assert!(e.contains("Max pays a single recipient"), "{e}");
    }

    #[test]
    fn an_amount_the_guessed_fee_calls_short_is_measured_up_to_max() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let most: u64 = api::build_transfer(sk, max(vec![])).unwrap().payments[0]
            .lovelace
            .parse()
            .unwrap();
        let asking = |lovelace: u64| {
            let mut r = request();
            r.payments[0].lovelace = Some(lovelace.to_string());
            r.payments[0].tokens = vec![];
            r
        };
        // A hair under Max: picking with the guessed budgets calls it short, as T05's 26.07 ₳ was…
        let e = api::draft_transfer(sk, asking(most - 5_000))
            .unwrap_err()
            .to_string();
        assert!(e.contains("Not enough ADA in the Seedelf balance"), "{e}");
        // …measured, it pays, at the fee the review shows.
        let result = api::build_transfer(sk, asking(most - 5_000)).unwrap();
        assert!(!result.max);
        assert_eq!(result.payments[0].lovelace, (most - 5_000).to_string());
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(
            result.change_lovelace.parse::<u64>().unwrap(),
            28_000_000 - (most - 5_000) - fee
        );
        assert_eq!(result.change_tokens, 1);
        // More than Max is short however it's measured.
        let e = api::build_transfer(sk, asking(most + 5_000))
            .unwrap_err()
            .to_string();
        assert!(e.contains("Not enough ADA in the Seedelf balance"), "{e}");
    }

    #[test]
    fn refuses_what_would_lose_or_misdirect_money() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let err = |r: TransferRequest| api::draft_transfer(sk, r).unwrap_err().to_string();

        // Names: 64 lowercase hex characters starting 5eed0e1f.
        for bad in [
            "5eed0e1f",
            &their_name().to_uppercase(),
            &format!("00{}", &their_name()[2..]),
            &format!("{}zz", &their_name()[..62]),
        ] {
            let mut r = request();
            r.payments[0].to = bad.to_string();
            assert!(err(r).contains("64 hex characters"), "{bad}");
        }
        assert!(api::is_seedelf_name(&their_name()));

        // The recipient's UTxO must hold that seedelf, in the contract, under a register.
        let mut r = request();
        r.payments[0].to = format!("{}00", &their_name()[..62]);
        assert!(err(r).contains("doesn't hold the Seedelf"));
        let mut r = request();
        r.payments[0].recipient.payment_cred = "00".repeat(28);
        assert!(err(r).contains("isn't in the Seedelf Wallet contract"));
        let mut r = request();
        r.payments[0].recipient.inline_datum = None;
        assert!(err(r).contains("no register"));
        let mut r = request();
        r.payments[0].recipient = under(&Register::new("00".repeat(48), "00".repeat(48)));
        assert!(err(r).contains("register isn't valid"));
        let identity = format!("c0{}", "00".repeat(47));
        let mut r = request();
        r.payments[0].recipient = under(&Register::new(
            Register::create(random_scalar()).unwrap().generator,
            identity,
        ));
        assert!(err(r).contains("register isn't valid"));

        // What pays: only this wallet's UTxOs, never one holding a seedelf.
        let mut r = request();
        r.utxos = owned();
        assert!(err(r).contains("holds a Seedelf"));
        assert!(
            api::draft_transfer(random_scalar(), request())
                .unwrap_err()
                .to_string()
                .contains("isn't this wallet's")
        );

        // Amounts.
        let mut r = request();
        r.payments[0].tokens[0].quantity = "0".into();
        assert!(err(r).contains("above zero"));
        let mut r = request();
        r.payments[0].lovelace = Some("45000000000000001".into());
        assert!(err(r).contains("45 billion"));
        let mut r = request();
        r.payments[0].tokens[0].quantity = "1234560001".into();
        assert!(err(r).contains("holds only 1234560000"));
        let mut r = request();
        r.payments[0].lovelace = Some("30000000".into());
        assert!(err(r).contains("Not enough ADA"));

        // Finishing needs the draft's seed and Ogmios's answer.
        let mut r = request();
        r.evaluation = Some(recorded()["evaluation"].clone());
        let e = api::finish_transfer(sk, r).unwrap_err().to_string();
        assert!(
            e.contains("finishing a transfer needs the draft's seed"),
            "{e}"
        );
        let mut r = request();
        r.seed = Some("ab".repeat(32));
        let e = api::finish_transfer(sk, r).unwrap_err().to_string();
        assert!(e.contains("evaluation"), "{e}");
    }

    /// Chunk 51, x2#2: a Seedelf's UTxO at the KEY address carrying the
    /// contract's hash, which Koios lists with the contract's own rows (its
    /// `payment_cred` the contract's 28 bytes), isn't in the contract, so it
    /// can't be paid: the register beside it is whatever a stranger wrote.
    #[test]
    fn a_seedelf_at_the_key_address_carrying_the_contracts_hash_cant_be_paid() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let config = seedelf_core::constants::get_config(1, true).unwrap();
        let mut r = request();
        r.payments[0].recipient.address =
            pallas_addresses::Address::Shelley(pallas_addresses::ShelleyAddress::new(
                pallas_addresses::Network::Testnet,
                pallas_addresses::ShelleyPaymentPart::Key(pallas_crypto::hash::Hash::new(
                    config.contract.wallet_contract_hash,
                )),
                pallas_addresses::ShelleyDelegationPart::Null,
            ))
            .to_bech32()
            .unwrap();
        assert_eq!(
            r.payments[0].recipient.payment_cred,
            hex::encode(config.contract.wallet_contract_hash),
            "as Koios lists it"
        );
        let said = api::draft_transfer(sk, r)
            .map(|_| "drafted".to_string())
            .unwrap_or_else(|e| e.to_string());
        assert!(
            said.contains("isn't in the Seedelf Wallet contract"),
            "{said}"
        );
        assert!(api::draft_transfer(sk, request()).is_ok());
    }

    /// The contract outputs of a send from the Cardano account: each one's
    /// register and lovelace. Everything else is change.
    fn contract_outputs(tx_cbor: &str) -> Vec<(Register, u64)> {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        tx.outputs()
            .iter()
            .filter_map(|o| Some((register_from(o.datum()?.into()), o.value().coin())))
            .collect()
    }

    #[test]
    fn the_cardano_account_pays_someones_seedelf_under_a_fresh_copy_of_its_register() {
        use super::move_in::{account_utxos, send, tusdm};
        use seedelf_crypto::cardano::{CardanoAccount, Role};

        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let to = their_name();
        let pay = |recipient: Option<UtxoResponse>, to: &str| {
            let mut r = send(
                account_utxos(&account),
                to,
                Some("5000000"),
                vec![tusdm("1")],
            );
            r.payments[0].recipient = recipient;
            api::account_send(&account, r)
        };

        let result = pay(Some(their_utxo()), &to).unwrap();
        assert_eq!(result.payments[0].to, to);
        assert_eq!(result.payments[0].lovelace, "5000000");
        let found = register_from_utxo(&their_utxo());
        let paid = contract_outputs(&result.tx_cbor);
        assert_eq!(paid.len(), 1, "one contract output: the payment");
        assert_eq!(paid[0].1, 5_000_000);
        assert!(build::is_payable(&paid[0].0));
        assert_ne!(
            paid[0].0.generator, found.generator,
            "never the register found"
        );
        assert!(!paid[0].0.is_owned(sk).unwrap(), "not ours");
        assert!(!result.tx_cbor.contains(&found.public_value));
        // Everything else goes back to the account's 0/0, and only its keys sign.
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let home = account.base_address(true, Role::Receive, 0).unwrap();
        assert!(
            tx.outputs()
                .iter()
                .all(|o| o.datum().is_some() || o.address().unwrap() == home)
        );
        assert!(tx.redeemers().is_empty(), "no script runs");

        // Whoever owns the register owns the payment.
        let bob = random_scalar();
        let result = pay(
            Some(under(
                &Register::create(bob).unwrap().rerandomize().unwrap(),
            )),
            &to,
        )
        .unwrap();
        assert!(
            contract_outputs(&result.tx_cbor)[0]
                .0
                .is_owned(bob)
                .unwrap()
        );

        // Only the UTxO holding that seedelf, in the contract, under a safe register.
        let err =
            |recipient: Option<UtxoResponse>, to: &str| pay(recipient, to).unwrap_err().to_string();
        assert!(err(None, &to).contains("needs the contract UTxO"));
        assert!(
            err(Some(their_utxo()), &format!("{}00", &to[..62]))
                .contains("doesn't hold the Seedelf")
        );
        let mut elsewhere = their_utxo();
        elsewhere.payment_cred = "00".repeat(28);
        assert!(err(Some(elsewhere), &to).contains("isn't in the Seedelf Wallet contract"));
        let identity = format!("c0{}", "00".repeat(47));
        let taken = Register::new(
            Register::create(random_scalar()).unwrap().generator,
            identity,
        );
        assert!(err(Some(under(&taken)), &to).contains("register isn't valid"));
        // A name that isn't whole is read as an address.
        assert!(err(Some(their_utxo()), &to[..62]).contains("isn't a Cardano address"));
    }
}

mod withdraw {
    use pallas_addresses::{
        Network as AddressNetwork, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
    };
    use pallas_crypto::hash::Hash;
    use pallas_traverse::MultiEraTx;
    use seedelf_crypto::cardano::{CardanoAccount, Role};
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_crypto::schnorr::random_scalar;
    use seedelf_koios::koios::UtxoResponse;
    use seedelf_wasm::api::{self, RemoveRequest, WithdrawRequest};
    use serde_json::{Value, json};

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// Real preprod evaluations, recorded by record-withdraw.mjs.
    fn recorded() -> Value {
        fixture("../extension/tests/fixtures/withdraw-preprod.json")
    }

    fn owned() -> Vec<UtxoResponse> {
        serde_json::from_value(
            fixture("../extension/tests/fixtures/owned-utxos.json")["owned_utxos"].clone(),
        )
        .unwrap()
    }

    /// The 15-word vector phrase's receive address: someone else's.
    fn theirs() -> String {
        fixture("../../seedelf-crypto/tests/vectors/cardano_account.json")["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 15)
            .unwrap()["preprod"]["receive_0"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// A recorded request; the recording leaves out the protocol parameters.
    fn request(which: &str) -> WithdrawRequest {
        let mut r = recorded()[which]["request"].clone();
        r["params"] = params();
        // Recorded paying one address, before a withdrawal could pay several.
        r["payments"] = json!([{"to": r["to"], "lovelace": r["lovelace"], "tokens": r["tokens"]}]);
        serde_json::from_value(r).unwrap()
    }

    fn removal(to: Option<String>) -> RemoveRequest {
        RemoveRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            utxo: owned().pop().unwrap(),
            to,
            seed: None,
            evaluation: None,
        }
    }

    fn with_evaluation<T>(mut r: T, set: impl FnOnce(&mut T)) -> T {
        set(&mut r);
        r
    }

    /// The wallet contract's own address: a script.
    fn contract() -> String {
        let config = seedelf_core::constants::get_config(1, true).unwrap();
        seedelf_core::address::wallet_contract(true, config.contract.wallet_contract_hash)
            .to_bech32()
            .unwrap()
    }

    /// The 12-word phrase's mainnet receive address: the wrong network.
    fn mainnet() -> String {
        fixture("../../seedelf-crypto/tests/vectors/cardano_account.json")["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 12)
            .unwrap()["mainnet"]["receive_0"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// Output addresses and lovelace.
    fn outputs(tx_cbor: &str) -> Vec<(String, u64)> {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        tx.outputs()
            .iter()
            .map(|o| (o.address().unwrap().to_bech32().unwrap(), o.value().coin()))
            .collect()
    }

    #[test]
    fn says_which_histories_a_withdrawal_spends_together() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let [ada, token] =
            [&owned()[0], &owned()[1]].map(|u| format!("{}#{}", u.tx_hash, u.tx_index));
        let class = |id: &str, origin: &str| api::ClassIn {
            id: id.into(),
            origin: origin.into(),
        };
        let with = |classes: Vec<(String, api::ClassIn)>| {
            let mut r = request("amount");
            r.classes = classes.into_iter().collect();
            r
        };

        // The token sent sits in one UTxO whose ADA doesn't pay: both go, and
        // the result says whose histories they were.
        let result = api::build_withdraw(
            sk,
            with(vec![
                (ada.clone(), class("public", "own")),
                (token.clone(), class("received:a2", "received")),
            ]),
        )
        .unwrap();
        assert_eq!(result.inputs.len(), 2);
        let mut mixed = result.classes_mixed.clone();
        mixed.sort();
        assert_eq!(mixed, vec!["public", "received:a2"]);

        // One history, or none known: nothing to say.
        let result = api::build_withdraw(
            sk,
            with(vec![
                (ada.clone(), class("public", "own")),
                (token.clone(), class("public", "own")),
            ]),
        )
        .unwrap();
        assert!(result.classes_mixed.is_empty());
        let result = api::build_withdraw(sk, request("amount")).unwrap();
        assert!(result.classes_mixed.is_empty());

        // A funding is read too, and a UTxO given no class is Unknown.
        let mut r = with(vec![(ada.clone(), class("session:0", "session"))]);
        r.funding = Some(api::Funding {
            session: Some("session:0".into()),
        });
        assert_eq!(api::build_withdraw(sk, r).unwrap().classes_mixed.len(), 2);

        // What the wallet can't read is refused, not guessed at.
        let e = api::build_withdraw(sk, with(vec![(ada.clone(), class("public", "nowhere"))]))
            .unwrap_err()
            .to_string();
        assert!(e.contains("isn't where a UTxO's money came from"), "{e}");
        let e = api::build_withdraw(sk, with(vec![("a1".into(), class("public", "own"))]))
            .unwrap_err()
            .to_string();
        assert!(e.contains("txHash#index"), "{e}");
    }

    #[test]
    fn builds_a_withdrawal_and_a_removal_measured_in_the_wallet() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let amount = api::build_withdraw(sk, request("amount")).unwrap();
        assert!(!amount.max);
        assert!(crate::covers(
            &amount.tx_cbor,
            &request("amount").utxos,
            &params()
        ));
        let removed = api::build_remove(sk, removal(Some(theirs()))).unwrap();
        assert!(crate::covers(
            &removed.tx_cbor,
            &[owned().pop().unwrap()],
            &params()
        ));
    }

    /// A bounty report against 1.11.3: Remove refused a UTxO holding two
    /// Seedelfs, so what it held stayed out of the balance. It burns the one
    /// the wallet lists the UTxO by, and the other comes back in an output of
    /// its own, the ADA in one holding none.
    #[test]
    fn removes_one_of_two_seedelfs_and_the_other_comes_back_alone() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut utxo = owned().pop().unwrap();
        let listed = utxo.asset_list.as_ref().unwrap()[0].clone();
        let other = format!("5eed0e1f{}", "09".repeat(28));
        utxo.asset_list
            .as_mut()
            .unwrap()
            .push(seedelf_koios::koios::Asset {
                asset_name: other.clone(),
                ..listed.clone()
            });
        utxo.value = "40000000".into();
        let removed = api::build_remove(
            sk,
            RemoveRequest {
                utxo: utxo.clone(),
                ..removal(None)
            },
        )
        .unwrap();
        assert_eq!(removed.name, listed.asset_name);
        assert!(removed.tokens.iter().any(|t| t.asset_name == other));
        assert!(crate::covers(&removed.tx_cbor, &[utxo], &params()));
        let bytes = hex::decode(&removed.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        // Each output: the tokens it holds, and its lovelace.
        let outputs: Vec<(usize, u64)> = tx
            .outputs()
            .iter()
            .map(|o| {
                let held = o.value().assets().iter().map(|p| p.assets().len()).sum();
                (held, o.value().coin())
            })
            .collect();
        let holding: Vec<&(usize, u64)> = outputs.iter().filter(|(held, _)| *held > 0).collect();
        assert_eq!(holding.len(), 1, "{outputs:?}");
        assert!(
            holding[0].0 == 1 && holding[0].1 < 2_000_000,
            "the other Seedelf alone at its least: {outputs:?}"
        );
        assert!(
            outputs
                .iter()
                .any(|(held, lovelace)| *held == 0 && *lovelace > 30_000_000),
            "the ADA beside no Seedelf: {outputs:?}"
        );
    }

    #[test]
    fn withdraws_an_amount_or_everything() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let rec = recorded();

        // An amount: exactly that to the address, the rest back to Seedelf.
        let draft = api::draft_withdraw(sk, request("amount")).unwrap();
        assert_eq!(
            serde_json::to_value(&draft.inputs).unwrap(),
            rec["amount"]["draft"]["inputs"]
        );
        let result = api::finish_withdraw(
            sk,
            with_evaluation(request("amount"), |r| {
                r.seed = Some("42".repeat(32));
                r.evaluation = Some(rec["amount"]["evaluation"].clone());
            }),
        )
        .unwrap();
        assert!(!result.max);
        assert_eq!(result.fee.total, rec["amount"]["final"]["fee"]["total"]);
        assert_eq!(
            (
                result.payments[0].lovelace.as_str(),
                result.payments[0].tokens.len()
            ),
            ("5000000", 1)
        );
        assert_eq!(
            (result.change_outputs, result.change_tokens, result.left),
            (1, 1, 0)
        );
        let outs = outputs(&result.tx_cbor);
        assert!(outs.contains(&(theirs(), 5_000_000)));

        // Max: every UTxO and token to the address, nothing back.
        let result = api::finish_withdraw(
            sk,
            with_evaluation(request("max"), |r| {
                r.seed = Some("42".repeat(32));
                r.evaluation = Some(rec["max"]["evaluation"].clone());
            }),
        )
        .unwrap();
        assert!(result.max);
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(result.payments[0].lovelace, (28_000_000 - fee).to_string());
        assert_eq!(result.payments[0].tokens.len(), 1);
        assert_eq!(
            (result.change_lovelace.as_str(), result.change_outputs),
            ("0", 0)
        );
        let outs = outputs(&result.tx_cbor);
        assert!(outs.iter().all(|(a, _)| *a == theirs()));
    }

    #[test]
    fn withdraws_to_several_addresses_at_once() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let rec = recorded();
        let mut r = request("amount");
        let mut second = r.payments[0].clone();
        second.lovelace = Some("2000000".into());
        second.tokens = vec![];
        r.payments.push(second);
        let result = api::finish_withdraw(
            sk,
            with_evaluation(r, |r| {
                r.seed = Some("42".repeat(32));
                r.evaluation = Some(rec["amount"]["evaluation"].clone());
            }),
        )
        .unwrap();
        assert!(!result.max);
        assert_eq!(result.payments.len(), 2);
        assert_eq!(result.payments[1].lovelace, "2000000");
        // Each address as asked, and the change back in, in a random order.
        let outs = outputs(&result.tx_cbor);
        assert!(outs.contains(&(theirs(), 5_000_000)));
        assert!(outs.contains(&(theirs(), 2_000_000)));
        assert_eq!(
            outs.iter().filter(|(a, _)| *a == contract()).count(),
            outs.len() - 2,
            "the change goes back in"
        );

        // Max is for one address.
        let mut two = request("max");
        two.payments.push(two.payments[0].clone());
        let e = api::draft_withdraw(sk, two).unwrap_err().to_string();
        assert!(e.contains("Max pays a single recipient"), "{e}");
    }

    #[test]
    fn a_short_amount_goes_up_to_the_least_the_payment_needs() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let rec = recorded();
        let finish = |lovelace: &str| {
            api::finish_withdraw(
                sk,
                with_evaluation(request("amount"), |r| {
                    r.payments[0].lovelace = Some(lovelace.into());
                    r.seed = Some("42".repeat(32));
                    r.evaluation = Some(rec["amount"]["evaluation"].clone());
                }),
            )
            .unwrap()
        };
        for asked in ["0", "500000"] {
            let result = finish(asked);
            let minimum = result.payments[0].minimum.clone().unwrap();
            assert_eq!(
                result.payments[0].lovelace, minimum,
                "{asked} goes up to the minimum"
            );
            let minimum: u64 = minimum.parse().unwrap();
            assert!(minimum > 1_000_000 && minimum < 2_000_000, "{minimum}");
            assert!(outputs(&result.tx_cbor).contains(&(theirs(), minimum)));
        }
        let result = finish("5000000");
        assert_eq!(result.payments[0].lovelace, "5000000");

        // Max has no minimum to speak of.
        let max = api::finish_withdraw(
            sk,
            with_evaluation(request("max"), |r| {
                r.seed = Some("42".repeat(32));
                r.evaluation = Some(rec["max"]["evaluation"].clone());
            }),
        )
        .unwrap();
        assert_eq!(max.payments[0].minimum, None);
    }

    #[test]
    fn says_the_most_an_amount_could_be_and_measures_one_the_guess_calls_short() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        // The most a payment of no tokens can be: the tUSDM stays, with the least ADA it needs.
        let mut most = request("amount");
        most.payments[0].lovelace = None;
        most.payments[0].tokens = vec![];
        most.most = true;
        let result = api::build_withdraw(sk, most).unwrap();
        let fee: u64 = result.fee.total.parse().unwrap();
        let kept: u64 = result.change_lovelace.parse().unwrap();
        assert_eq!(result.change_minimum, result.change_lovelace);
        assert_eq!((result.change_tokens, result.left), (1, 0));
        let top: u64 = result.payments[0].lovelace.parse().unwrap();
        assert_eq!(top, 28_000_000 - fee - kept);
        assert!(outputs(&result.tx_cbor).contains(&(theirs(), top)));
        // Without `most`, a null amount is still Max: every token, nothing back.
        let mut everything = request("amount");
        everything.payments[0].lovelace = None;
        everything.payments[0].tokens = vec![];
        let all = api::build_withdraw(sk, everything).unwrap();
        assert_eq!(
            (all.payments[0].tokens.len(), all.change_lovelace.as_str()),
            (1, "0")
        );

        // A hair under it: the guessed budgets call it short; measured, it pays.
        let asking = |lovelace: u64| {
            let mut r = request("amount");
            r.payments[0].lovelace = Some(lovelace.to_string());
            r.payments[0].tokens = vec![];
            r
        };
        let e = api::draft_withdraw(sk, asking(top - 5_000))
            .unwrap_err()
            .to_string();
        assert!(e.contains("Not enough ADA in the Seedelf balance"), "{e}");
        let paid = api::build_withdraw(sk, asking(top - 5_000)).unwrap();
        assert_eq!(paid.payments[0].lovelace, (top - 5_000).to_string());
        assert!(paid.change_lovelace.parse::<u64>().unwrap() >= kept);
        let e = api::build_withdraw(sk, asking(top + 5_000))
            .unwrap_err()
            .to_string();
        assert!(e.contains("Not enough ADA in the Seedelf balance"), "{e}");
        // A session's funding keeps its picking: no measuring past it.
        let mut funding = asking(top - 5_000);
        funding.funding = Some(Default::default());
        let e = api::build_withdraw(sk, funding).unwrap_err().to_string();
        assert!(e.contains("Not enough ADA in the Seedelf balance"), "{e}");
    }

    /// `n` of the phrase's 25 ADA UTxO, each its own outpoint.
    fn many(n: u64) -> Vec<UtxoResponse> {
        let base = owned().into_iter().next().unwrap();
        (0..n)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..base.clone()
            })
            .collect()
    }

    /// Each part's inputs, all of them: none spent by two.
    fn disjoint(parts: &[Vec<api::OutRef>]) -> bool {
        let mut all: Vec<(String, u64)> = parts
            .iter()
            .flatten()
            .map(|i| (i.tx_hash.clone(), i.tx_index))
            .collect();
        let n = all.len();
        all.sort();
        all.dedup();
        all.len() == n
    }

    #[test]
    fn an_amount_more_utxos_pay_than_one_transaction_spends_goes_in_parts_each_spending_its_own() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut r = request("max");
        r.utxos = many(40);
        r.payments[0].lovelace = Some("600000000".into());
        // 600 ADA from 25 ADA UTxOs needs 24 of them: more than one transaction spends (the owner's test of 1.6.0).
        let e = api::build_withdraw(sk, r.clone()).err().unwrap();
        assert!(seedelf_core::build::is_too_many(&e), "{e}");
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert_eq!(parts.len(), 2);
        // All of it, between them; each spends its own, under its own one-time key.
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, 600_000_000);
        assert!(
            parts
                .iter()
                .all(|p| p.inputs.len() <= api::MAX_WITHDRAW_UTXOS)
        );
        assert!(disjoint(
            &parts.iter().map(|p| p.inputs.clone()).collect::<Vec<_>>()
        ));
        assert_ne!(parts[0].tx_hash, parts[1].tx_hash);
        assert_ne!(parts[0].seed, parts[1].seed);
        // The first pays all of the largest 20 but its fee; the last what's left, with change.
        assert_eq!(parts[0].inputs.len(), 20);
        assert_eq!(parts[0].change_lovelace, "0");
    }

    /// `n` of the phrase's UTxO holding tUSDM, each its own outpoint, as a pool's boxes brought back each hold a
    /// little of its token; and the token, all of it.
    fn spread(n: u64) -> (Vec<UtxoResponse>, api::TokenAmount) {
        let token = owned().into_iter().nth(1).unwrap();
        let held = token.asset_list.clone().unwrap()[0].clone();
        let utxos = (0..n)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                ..token.clone()
            })
            .collect();
        let all = held.quantity.parse::<u128>().unwrap() * n as u128;
        let amount = api::TokenAmount {
            policy_id: held.policy_id,
            asset_name: held.asset_name,
            quantity: all.to_string(),
        };
        (utxos, amount)
    }

    #[test]
    fn all_of_a_token_in_more_utxos_than_one_transaction_spends_goes_in_parts() {
        // The owner's test of 1.6.0: "attempting to send all my min to myself".
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (utxos, all) = spread(30);
        let mut r = request("max");
        r.utxos = utxos;
        r.payments[0].lovelace = Some("0".into());
        r.payments[0].tokens = vec![all.clone()];
        let e = api::build_withdraw(sk, r.clone()).err().unwrap();
        assert!(seedelf_core::build::is_too_many(&e), "{e}");
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert_eq!(parts.len(), 2);
        // Every token between them, each part what its UTxOs hold; each spends its own.
        let sent: u128 = parts
            .iter()
            .flat_map(|p| p.payments[0].tokens.iter())
            .map(|t| t.quantity.parse::<u128>().unwrap())
            .sum();
        assert_eq!(sent.to_string(), all.quantity);
        assert_eq!(
            parts.iter().map(|p| p.inputs.len()).collect::<Vec<_>>(),
            vec![20, 10]
        );
        assert!(disjoint(
            &parts.iter().map(|p| p.inputs.clone()).collect::<Vec<_>>()
        ));
        // Their other ADA stays private: each carries the least its tokens need, the rest is change.
        assert!(parts.iter().all(|p| p.change_lovelace != "0"));
    }

    #[test]
    fn everything_takes_every_utxo_in_parts_of_twenty() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut r = request("max");
        r.utxos = many(45);
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert_eq!(
            parts.iter().map(|p| p.inputs.len()).collect::<Vec<_>>(),
            vec![20, 20, 5]
        );
        assert_eq!(
            parts.iter().map(|p| p.left).collect::<Vec<_>>(),
            vec![0, 0, 0]
        );
        assert!(disjoint(
            &parts.iter().map(|p| p.inputs.clone()).collect::<Vec<_>>()
        ));
    }

    #[test]
    fn a_withdrawal_one_transaction_spends_is_one_part() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let parts = api::build_withdraw_parts(sk, request("max")).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].left, 0);
    }

    /// A session's funding of `lovelace` and `tokens` into a one-time account (`theirs()` stands in), with the
    /// account's 5 ₳ collateral beside it, as sessions.ts asks for one; session 9's.
    fn funding(
        utxos: Vec<UtxoResponse>,
        lovelace: u64,
        tokens: Vec<api::TokenAmount>,
    ) -> WithdrawRequest {
        let mut r = request("max");
        r.utxos = utxos;
        r.payments = vec![
            api::WithdrawPayment {
                to: theirs(),
                lovelace: Some(lovelace.to_string()),
                tokens,
            },
            api::WithdrawPayment {
                to: theirs(),
                lovelace: Some("5000000".into()),
                tokens: vec![],
            },
        ];
        r.funding = Some(api::Funding {
            session: Some("session:9".into()),
        });
        r
    }

    #[test]
    fn a_funding_more_utxos_pay_than_one_transaction_spends_goes_in_parts_its_collateral_in_the_first()
     {
        // The owner, after 1.6.0's payments in parts: "if a user wants to sell X tokens on minswap but to fund the
        // private one time flow it requires that tx to be split".
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (utxos, all) = spread(30);
        let r = funding(utxos, 0, vec![all.clone()]);
        let e = api::build_withdraw(sk, r.clone()).err().unwrap();
        assert!(seedelf_core::build::is_too_many(&e), "{e}");
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert_eq!(parts.len(), 2);
        // Every token into the account between them; each spends its own.
        let sent: u128 = parts
            .iter()
            .flat_map(|p| p.payments[0].tokens.iter())
            .map(|t| t.quantity.parse::<u128>().unwrap())
            .sum();
        assert_eq!(sent.to_string(), all.quantity);
        assert!(disjoint(
            &parts.iter().map(|p| p.inputs.clone()).collect::<Vec<_>>()
        ));
        // The collateral once, in the first part: an output of ADA alone, 5 ₳, at the account.
        assert_eq!(
            parts.iter().map(|p| p.payments.len()).collect::<Vec<_>>(),
            vec![2, 1]
        );
        assert_eq!(
            (
                parts[0].payments[1].lovelace.as_str(),
                parts[0].payments[1].tokens.len()
            ),
            ("5000000", 0)
        );
        let fives = parts
            .iter()
            .flat_map(|p| outputs(&p.tx_cbor))
            .filter(|o| *o == (theirs(), 5_000_000))
            .count();
        assert_eq!(fives, 1);
    }

    #[test]
    fn a_funding_in_parts_takes_its_own_money_first_and_another_sessions_last() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        let utxo = |at: u64, lovelace: u64| UtxoResponse {
            tx_hash: format!("{at:064x}"),
            value: lovelace.to_string(),
            ..base.clone()
        };
        let class = |id: &str, origin: &str| api::ClassIn {
            id: id.into(),
            origin: origin.into(),
        };
        let received: Vec<UtxoResponse> = (1..=30).map(|i| utxo(i, 25_000_000)).collect();
        let at = |u: &UtxoResponse| format!("{}#{}", u.tx_hash, u.tx_index);
        let spent = |parts: &[api::WithdrawResult]| -> Vec<String> {
            parts
                .iter()
                .flat_map(|p| p.inputs.iter())
                .map(|i| format!("{}#{}", i.tx_hash, i.tx_index))
                .collect()
        };

        // Another session's money, the largest UTxOs here, is taken last: never, while received money pays.
        let other: Vec<UtxoResponse> = (101..=110).map(|i| utxo(i, 30_000_000)).collect();
        let mut r = funding(
            [received.clone(), other.clone()].concat(),
            600_000_000,
            vec![],
        );
        r.classes = received
            .iter()
            .map(|u| (at(u), class("received:x", "received")))
            .chain(other.iter().map(|u| (at(u), class("session:3", "session"))))
            .collect();
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert!(parts.len() >= 2);
        let taken = spent(&parts);
        assert!(other.iter().all(|u| !taken.contains(&at(u))), "{taken:?}");

        // A top-up's own money, the smallest here, first of all: the whole of it in the first part.
        let own: Vec<UtxoResponse> = (201..=210).map(|i| utxo(i, 10_000_000)).collect();
        let mut r = funding(
            [received.clone(), own.clone()].concat(),
            600_000_000,
            vec![],
        );
        r.classes = received
            .iter()
            .map(|u| (at(u), class("received:x", "received")))
            .chain(own.iter().map(|u| (at(u), class("session:9", "session"))))
            .collect();
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        let first = spent(&parts[..1]);
        assert!(own.iter().all(|u| first.contains(&at(u))), "{first:?}");
    }

    #[test]
    fn a_funding_one_transaction_pays_is_one_part_with_its_collateral() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let parts = api::build_withdraw_parts(sk, funding(many(4), 40_000_000, vec![])).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(
            parts[0]
                .payments
                .iter()
                .map(|p| p.lovelace.as_str())
                .collect::<Vec<_>>(),
            vec!["40000000", "5000000"]
        );
    }

    #[test]
    fn max_takes_the_twenty_largest_and_says_what_is_left() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        let utxos: Vec<UtxoResponse> = (0..25u64)
            .map(|i| UtxoResponse {
                tx_hash: format!("{:064x}", i + 1),
                value: (2_000_000 + i * 100_000).to_string(),
                ..base.clone()
            })
            .collect();
        let spends: Vec<Value> = (0..20)
            .map(|i| json!({"validator": {"index": i, "purpose": "spend"}, "budget": {"memory": 76_043, "cpu": 337_845_799}}))
            .collect();
        let mut r = request("max");
        r.utxos = utxos;
        r.seed = Some("42".repeat(32));
        r.evaluation = Some(json!({"result": spends}));
        let result = api::finish_withdraw(sk, r).unwrap();
        assert_eq!((result.inputs.len(), result.left), (20, 5));
        // The largest 20: every value from 2.5 ADA up.
        let smallest = (0..5u64)
            .map(|i| format!("{:064x}", i + 1))
            .collect::<Vec<_>>();
        assert!(result.inputs.iter().all(|i| !smallest.contains(&i.tx_hash)));
    }

    #[test]
    fn max_leaves_out_a_utxo_whose_tokens_would_overflow_the_rest() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        // Three UTxOs of 2^63 − 1 of one token, paid into the Seedelf by a stranger.
        let junk: Vec<UtxoResponse> = (0..3u8)
            .map(|i| UtxoResponse {
                tx_hash: hex::encode([0x70 + i; 32]),
                tx_index: 0,
                value: "2000000".into(),
                asset_list: serde_json::from_value(json!([{
                    "policy_id": "ab".repeat(28), "asset_name": "6a756e6b",
                    "quantity": ((1u64 << 63) - 1).to_string(), "decimals": 0, "fingerprint": "",
                }]))
                .unwrap(),
                ..base.clone()
            })
            .collect();
        let mut r = request("max");
        let mine = r.utxos.len();
        r.utxos.extend(junk);
        let result = api::build_withdraw(sk, r).unwrap();
        assert!(result.max);
        assert_eq!((result.inputs.len(), result.left), (mine + 2, 1));
        assert!(
            result
                .inputs
                .iter()
                .all(|i| i.tx_hash != hex::encode([0x72u8; 32]))
        );
    }

    #[test]
    fn a_utxo_with_a_reference_script_is_refused_by_name_before_anything_is_proven() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let base = owned().into_iter().next().unwrap();
        let rows: Vec<UtxoResponse> = serde_json::from_str(include_str!(
            "../../../seedelf-core/tests/fixtures/reference_script_utxo.json"
        ))
        .unwrap();
        // Paid into the Seedelf by anyone: the wallet's evaluator can't take it.
        let scripted = UtxoResponse {
            tx_hash: hex::encode([0x71u8; 32]),
            reference_script: rows[0].reference_script.clone(),
            ..base
        };
        for max in [true, false] {
            let mut r = request(if max { "max" } else { "amount" });
            r.utxos.push(scripted.clone());
            let err = api::build_withdraw(sk, r).err().unwrap().to_string();
            assert!(
                err.contains(&format!("UTxO {}#", scripted.tx_hash))
                    && err.contains("holds a reference script")
                    && err.contains("so a Seedelf spend can't take it"),
                "{err}"
            );
        }
        // The worker leaves it out (script-spend.ts's spendable), and Max
        // takes the rest.
        assert!(api::build_withdraw(sk, request("max")).is_ok());
    }

    #[test]
    fn removes_its_own_seedelf_to_an_address_or_back_to_seedelf() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let rec = recorded();
        let finish = |to: Option<String>| {
            let mut r = removal(to);
            r.seed = Some("42".repeat(32));
            r.evaluation = Some(rec["remove"]["evaluation"].clone());
            api::finish_remove(sk, r).unwrap()
        };

        let result = finish(Some(theirs()));
        assert_eq!(result.fee.total, rec["remove"]["final"]["fee"]["total"]);
        assert!(
            result
                .name
                .starts_with(&format!("5eed0e1f{}", hex::encode("web-wallet")))
        );
        let fee: u64 = result.fee.total.parse().unwrap();
        assert_eq!(result.lovelace, (1_500_000 - fee).to_string());
        assert_eq!(outputs(&result.tx_cbor), vec![(theirs(), 1_500_000 - fee)]);
        let bytes = hex::decode(&result.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let burned: Vec<i64> = tx
            .mints()
            .iter()
            .flat_map(|p| p.assets().into_iter().map(|a| a.mint_coin().unwrap()))
            .collect();
        assert_eq!(burned, vec![-1]);

        // Back into the Seedelf balance: one contract output, under a fresh
        // register. That needs a real seedelf's 1.74986 ADA: the synthetic
        // one's 1.5 less the fee is below a contract output's minimum.
        let e = api::finish_remove(
            sk,
            with_evaluation(removal(None), |r| {
                r.seed = Some("42".repeat(32));
                r.evaluation = Some(rec["remove"]["evaluation"].clone());
            }),
        )
        .unwrap_err();
        assert!(e.to_string().contains("Not enough ADA"), "{e}");
        let finish = |to: Option<String>| {
            let mut r = removal(to);
            r.utxo.value = "1749860".into();
            r.seed = Some("42".repeat(32));
            r.evaluation = Some(rec["remove"]["evaluation"].clone());
            api::finish_remove(sk, r).unwrap()
        };
        let result = finish(None);
        assert_eq!(result.to, None);
        let outs = outputs(&result.tx_cbor);
        assert_eq!(outs.len(), 1);
        assert!(outs[0].0.starts_with("addr_test1w"), "{}", outs[0].0);
    }

    /// Chunk 51, w1b#2: a Seedelf's UTxO can hold other tokens beside it. The
    /// deployed policy (seedelf.ak at 5b82530) checks only the minted name,
    /// so anyone can mint a Seedelf with tokens of their own under a register
    /// of ours, and the wallet lists it as ours. A removal moves those tokens
    /// with the ADA, so its result names each one for Remove's review, as
    /// every other result whose change goes where the user picks does.
    #[test]
    fn a_removal_names_the_other_tokens_it_moves() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (policy, name) = ("cd".repeat(28), hex::encode("junk"));
        let mut utxo = owned().pop().unwrap();
        assert_eq!(
            utxo.asset_list.as_ref().map(Vec::len),
            Some(1),
            "the fixture's Seedelf UTxO holds its Seedelf alone"
        );
        // 3 ₳: enough for an output carrying the token after the fee.
        utxo.value = "3000000".into();
        utxo.asset_list
            .as_mut()
            .unwrap()
            .push(seedelf_koios::koios::Asset {
                decimals: 0,
                quantity: "100".into(),
                policy_id: policy.clone(),
                asset_name: name.clone(),
                fingerprint: String::new(),
            });
        // Where it goes "to the account": its receive address 0/0.
        let account = CardanoAccount::from_phrase(PHRASE, 0)
            .unwrap()
            .base_address(true, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap();
        // How much of the token each output pays, by address.
        let paid = |tx_cbor: &str| -> Vec<(String, u64)> {
            let bytes = hex::decode(tx_cbor).unwrap();
            let tx = MultiEraTx::decode(&bytes).unwrap();
            let mut paid = Vec::new();
            for output in tx.outputs() {
                let value = output.value();
                for group in value.assets() {
                    for asset in group.assets() {
                        if hex::encode(group.policy()) == policy
                            && hex::encode(asset.name()) == name
                        {
                            paid.push((
                                output.address().unwrap().to_bech32().unwrap(),
                                asset.output_coin().unwrap(),
                            ));
                        }
                    }
                }
            }
            paid
        };
        for to in [Some(account.clone()), None] {
            let mut r = removal(to.clone());
            r.utxo = utxo.clone();
            let result = api::build_remove(sk, r).unwrap();
            let paid = paid(&result.tx_cbor);
            assert_eq!(paid.iter().map(|(_, q)| q).sum::<u64>(), 100, "{to:?}");
            match &to {
                Some(account) => assert!(paid.iter().all(|(at, _)| at == account), "{paid:?}"),
                // Back into the private balance: the contract.
                None => assert!(
                    paid.iter().all(|(at, _)| at.starts_with("addr_test1w")),
                    "{paid:?}"
                ),
            }
            // In the JSON the worker turns into the review.
            assert_eq!(
                serde_json::to_value(&result).unwrap()["tokens"],
                json!([{ "policyId": policy, "assetName": name, "quantity": "100" }]),
                "the result names the token that goes with the ADA ({to:?})"
            );
        }
        // A Seedelf alone brings back no token.
        let alone = api::build_remove(sk, removal(Some(theirs()))).unwrap();
        assert_eq!(serde_json::to_value(&alone).unwrap()["tokens"], json!([]));
    }

    /// The KEY address carrying the contract's hash, on preprod: no key has
    /// that hash, so nothing there can ever be spent.
    fn at_the_contracts_hash_as_a_key() -> String {
        let config = seedelf_core::constants::get_config(1, true).unwrap();
        pallas_addresses::Address::Shelley(ShelleyAddress::new(
            AddressNetwork::Testnet,
            ShelleyPaymentPart::Key(Hash::new(config.contract.wallet_contract_hash)),
            ShelleyDelegationPart::Null,
        ))
        .to_bech32()
        .unwrap()
    }

    /// Chunk 51, x2#2: Koios lists a credential's UTxOs by its 28 bytes, a
    /// key's and a script's alike, so asked for the contract's it lists the
    /// KEY address with the same 28 bytes too, its `payment_cred` the
    /// contract's. A stranger's output there under one of the user's
    /// registers isn't in the contract: nothing can spend it, and a private
    /// spend that took it failed at the node. Every private spend's check
    /// (`check_spendable`, here a withdrawal's) and a removal refuse it.
    #[test]
    fn a_key_address_carrying_the_contracts_hash_holds_nothing_to_spend() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let burnt = at_the_contracts_hash_as_a_key();
        let mut withdrawal = request("amount");
        for utxo in &mut withdrawal.utxos {
            utxo.address = burnt.clone();
        }
        let mut removal_there = removal(Some(theirs()));
        removal_there.utxo.address = burnt.clone();
        let config = seedelf_core::constants::get_config(1, true).unwrap();
        assert_eq!(
            removal_there.utxo.payment_cred,
            hex::encode(config.contract.wallet_contract_hash),
            "as Koios lists it"
        );
        let said: Vec<(&str, String)> = vec![
            (
                "a withdrawal",
                api::draft_withdraw(sk, withdrawal)
                    .map(|_| "drafted".to_string())
                    .unwrap_or_else(|e| e.to_string()),
            ),
            (
                "a removal",
                api::draft_remove(sk, removal_there)
                    .map(|_| "drafted".to_string())
                    .unwrap_or_else(|e| e.to_string()),
            ),
        ];
        let wrong: Vec<_> = said
            .iter()
            .filter(|(_, said)| !said.contains("isn't in the Seedelf Wallet contract"))
            .collect();
        assert!(wrong.is_empty(), "spent from a key address: {wrong:?}");
        // At the contract's own script address, the same rows spend.
        assert!(api::draft_withdraw(sk, request("amount")).is_ok());
        assert!(api::draft_remove(sk, removal(Some(theirs()))).is_ok());
    }

    #[test]
    fn refuses_what_would_lose_or_misdirect_money() {
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let err = |r: WithdrawRequest| api::draft_withdraw(sk, r).unwrap_err().to_string();
        let to = |to: &str| {
            let mut r = request("amount");
            r.payments[0].to = to.into();
            r
        };

        // Only an address on preprod that a payment can go to: not a stake
        // address, another network's or a Byron one, which the wallet can't
        // pay (chunk 51, r2a#1). A script's address the ledger takes, with no
        // datum, the contract's own included: the screens warn of it.
        assert!(err(to("nope")).contains("isn't a Cardano address"));
        let stake = "stake_test1urj40zgr2gy4788kl54h6x3gu0pukq5lfr8nflufpg5dzas324ywz";
        for bad in [mainnet(), stake.to_string()] {
            let e = err(to(&bad));
            assert!(
                e.contains("Payments go to an address on preprod"),
                "{bad}: {e}"
            );
        }
        let byron = "37btjrVyb4KDXBNC4haBVPCrro8AQPHwvCMp3RFhhSVWwfFmZ6wwzSK6JK1hY6wHNmtrpTf1kdbva8TCneM2YsiXT7mrzT21EacHnPpz5YyUdj64na";
        assert_eq!(err(to(byron)), "Seedelf Wallet can't pay a Byron address");
        assert!(api::draft_withdraw(sk, to(&contract())).is_ok());

        // Max takes no token amounts; spends only this wallet's UTxOs, never a seedelf's.
        assert!(err(request("amount").tap_max()).contains("takes no token amounts"));
        let mut r = request("amount");
        r.utxos = owned();
        assert!(err(r).contains("holds a Seedelf"));
        assert!(
            api::draft_withdraw(random_scalar(), request("amount"))
                .unwrap_err()
                .to_string()
                .contains("isn't this wallet's")
        );

        // Removing: only this wallet's seedelf, from a UTxO holding one (or more: the one it's listed by).
        let theirs: Vec<UtxoResponse> = serde_json::from_value(
            fixture("../extension/tests/fixtures/koios-preprod.json")["contract_utxos"].clone(),
        )
        .unwrap();
        let mut r = removal(None);
        r.utxo = theirs[0].clone();
        assert!(
            api::draft_remove(sk, r)
                .unwrap_err()
                .to_string()
                .contains("isn't this wallet's")
        );
        let mut r = removal(None);
        r.utxo = owned().remove(0);
        assert!(
            api::draft_remove(sk, r)
                .unwrap_err()
                .to_string()
                .contains("holds no Seedelf")
        );
        let r = removal(Some(mainnet()));
        assert!(
            api::draft_remove(sk, r)
                .unwrap_err()
                .to_string()
                .contains("Payments go to an address on preprod")
        );
        let e = api::finish_remove(sk, removal(None))
            .unwrap_err()
            .to_string();
        assert!(
            e.contains("finishing a removal needs the draft's seed"),
            "{e}"
        );
    }

    trait TapMax {
        fn tap_max(self) -> Self;
    }

    impl TapMax for WithdrawRequest {
        /// Max, but with the amount's tokens left in.
        fn tap_max(mut self) -> Self {
            self.payments[0].lovelace = None;
            self
        }
    }

    #[test]
    fn knows_the_accounts_own_addresses() {
        let vectors = fixture("../../seedelf-crypto/tests/vectors/cardano_account.json");
        let v12 = vectors["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 12)
            .unwrap();
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let own = |a: &str| api::is_own_address(&account, a, &[]).unwrap();
        assert!(own(v12["preprod"]["receive_0"].as_str().unwrap()));
        assert!(own(v12["mainnet"]["receive_0"].as_str().unwrap()));
        assert!(!own(&theirs()));
        assert!(!own(&contract()));
        assert!(!own("nope"));
    }

    /// An address from payment and staking parts, on preprod.
    fn shelley(payment: ShelleyPaymentPart, delegation: ShelleyDelegationPart) -> String {
        ShelleyAddress::new(AddressNetwork::Testnet, payment, delegation)
            .to_bech32()
            .unwrap()
    }

    #[test]
    fn knows_the_accounts_own_addresses_by_payment_key_too() {
        // Privacy review §2.17: the wallet spends anything under its payment
        // keys, whatever the staking part, so Make public warns about those too.
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let own = |a: &str, known: &[String]| api::is_own_address(&account, a, known).unwrap();
        let key = |role, index| account.key_hash(role, index).unwrap();
        let foreign_stake = Hash::<28>::from([7; 28]);
        let foreign_key = Hash::<28>::from([9; 28]);

        // An enterprise address of receive 0, and of change 19, the last always matched.
        let enterprise = |role, index| {
            shelley(
                ShelleyPaymentPart::Key(key(role, index)),
                ShelleyDelegationPart::Null,
            )
        };
        assert!(own(&enterprise(Role::Receive, 0), &[]));
        assert!(own(
            &enterprise(Role::Change, api::OWN_KEYS_ALWAYS - 1),
            &[]
        ));
        // Receive 0's key with someone else's stake key.
        assert!(own(
            &shelley(
                ShelleyPaymentPart::Key(key(Role::Receive, 0)),
                ShelleyDelegationPart::Key(foreign_stake),
            ),
            &[],
        ));
        // A key past the first 20 counts once the last reading found it.
        let far = enterprise(Role::Receive, 25);
        assert!(!own(&far, &[]));
        let known = [hex::encode(key(Role::Receive, 25)).to_uppercase()];
        assert!(own(&far, &known));
        // Someone else's key and stake key are nobody's own.
        assert!(!own(
            &shelley(
                ShelleyPaymentPart::Key(foreign_key),
                ShelleyDelegationPart::Key(foreign_stake),
            ),
            &known,
        ));
        assert!(!own(
            &shelley(
                ShelleyPaymentPart::Key(foreign_key),
                ShelleyDelegationPart::Null
            ),
            &[],
        ));
    }

    #[test]
    fn the_accounts_stake_key_alone_doesnt_make_an_address_its_own() {
        // The 2026-11-02 bounty report: anyone can pair their own payment key
        // with the account's stake key, public in every address it hands out,
        // and Send said a payment there comes back.
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let own = |a: &str| api::is_own_address(&account, a, &[]).unwrap();
        let carries = |a: &str| api::carries_stake_key(&account, a).unwrap();
        let key = |role, index| account.key_hash(role, index).unwrap();
        let ours = ShelleyDelegationPart::Key(key(Role::Staking, 0));
        let stranger = CardanoAccount::from_phrase(PHRASE, 1)
            .unwrap()
            .key_hash(Role::Receive, 0)
            .unwrap();

        let franken = shelley(ShelleyPaymentPart::Key(stranger), ours.clone());
        assert!(!own(&franken));
        assert!(carries(&franken));

        // The account's own key past the first 20, under its stake key, as
        // another wallet of the same phrase may hand out: looked for further.
        let far = shelley(
            ShelleyPaymentPart::Key(key(Role::Change, api::OWN_KEYS_STAKED - 1)),
            ours.clone(),
        );
        assert!(own(&far));
        assert!(carries(&far));
        // Without the stake key it isn't, until a reading finds the key.
        let far = shelley(
            ShelleyPaymentPart::Key(key(Role::Receive, 300)),
            ShelleyDelegationPart::Null,
        );
        assert!(!own(&far));
        assert!(!carries(&far));

        assert!(!carries(&theirs()));
        assert!(!carries("nope"));
    }
}

mod staking {
    use std::collections::{BTreeSet, HashMap};

    use pallas_crypto::hash::Hasher;
    use pallas_crypto::key::ed25519::{PublicKey, Signature};
    use pallas_primitives::conway::{self, Certificate, DRep};
    use pallas_primitives::{Fragment, StakeCredential};
    use pallas_traverse::MultiEraTx;
    use seedelf_crypto::cardano::{CardanoAccount, Role};
    use seedelf_wasm::api::{
        self, PathedUtxo, SendRequest, StakeStateIn, StakingAction, StakingRequest,
    };
    use serde_json::Value;

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const LOGIC: &str = "pool1rccstu3l9ty3k0a5cd06fl3szsss9r34dcg5j38fqgq9kvng0tg";
    const LOGIC_DREP: &str = "drep1ydmraa6kv8cvmry059v608tehl50nfmg0z764lmsqkvwurs40sw2z";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// The 12-word phrase's recorded preprod account UTxOs, each with its path.
    fn account_utxos(account: &CardanoAccount) -> Vec<PathedUtxo> {
        let doc = fixture("../extension/tests/fixtures/koios-preprod.json");
        let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
        let mut paths = HashMap::new();
        for role in [Role::Receive, Role::Change] {
            for index in 0..20 {
                let addr = account
                    .base_address(true, role, index)
                    .unwrap()
                    .to_bech32()
                    .unwrap();
                paths.insert(addr, (role as u32, index));
            }
        }
        doc["accounts"][&stake]["account_utxos"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|row| {
                let (role, index) = *paths.get(row["address"].as_str().unwrap())?;
                Some(PathedUtxo {
                    utxo: serde_json::from_value(row.clone()).unwrap(),
                    role,
                    index,
                })
            })
            .collect()
    }

    /// The account as Koios's `account_info` recorded it: registered, with
    /// LOGIC, always abstaining, and 57.475311 ADA of rewards.
    fn recorded() -> StakeStateIn {
        let doc = fixture("../extension/tests/fixtures/staking-preprod.json");
        let info = &doc["account_info"][0];
        StakeStateIn {
            registered: info["status"] == "registered",
            deposit: info["deposit"].as_str().unwrap().into(),
            rewards: info["rewards_available"].as_str().unwrap().into(),
            drep: info["delegated_drep"].as_str().map(String::from),
        }
    }

    fn unregistered() -> StakeStateIn {
        StakeStateIn {
            registered: false,
            deposit: "0".into(),
            rewards: "0".into(),
            drep: None,
        }
    }

    fn request(
        account: &CardanoAccount,
        action: StakingAction,
        state: StakeStateIn,
    ) -> StakingRequest {
        StakingRequest {
            network: "preprod".into(),
            params: params(),
            utxos: account_utxos(account),
            action,
            state,
            drep: None,
            invalid_hereafter: None,
        }
    }

    struct Signed {
        certificates: Vec<Certificate>,
        withdrawals: Vec<(Vec<u8>, u64)>,
        /// Each vote's voter, action and vote.
        votes: Vec<(conway::Voter, conway::GovActionId, conway::Vote)>,
        /// Key hashes, hex, of every valid signature.
        signers: BTreeSet<String>,
        /// The spent UTxOs' payment keys, hex.
        payment_keys: BTreeSet<String>,
    }

    /// Decodes a signed transaction and checks each signature is over its id.
    fn signed(account: &CardanoAccount, tx_cbor: &str, tx_hash: &str) -> Signed {
        let bytes = hex::decode(tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        assert_eq!(hex::encode(*tx.hash()), tx_hash);
        let mut signers = BTreeSet::new();
        for w in tx.vkey_witnesses().iter() {
            let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
            let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
            assert!(
                PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)),
                "a signature over the transaction's own id"
            );
            signers.insert(hex::encode(Hasher::<224>::hash(&key)));
        }
        let creds: HashMap<String, String> = account_utxos(account)
            .into_iter()
            .map(|p| {
                (
                    format!("{}#{}", p.utxo.tx_hash, p.utxo.tx_index),
                    p.utxo.payment_cred,
                )
            })
            .collect();
        let payment_keys = tx
            .inputs()
            .iter()
            .map(|i| creds[&format!("{}#{}", hex::encode(*i.hash()), i.index())].clone())
            .collect();
        let body = conway::Tx::decode_fragment(&bytes)
            .unwrap()
            .transaction_body;
        Signed {
            certificates: body.certificates.map(|c| c.to_vec()).unwrap_or_default(),
            withdrawals: body
                .withdrawals
                .map(|w| w.iter().map(|(a, l)| (a.to_vec(), *l)).collect())
                .unwrap_or_default(),
            votes: body
                .voting_procedures
                .iter()
                .flat_map(|v| v.iter())
                .flat_map(|(voter, procedures)| {
                    procedures
                        .iter()
                        .map(move |(a, p)| (voter.clone(), a.clone(), p.vote.clone()))
                })
                .collect(),
            signers,
            payment_keys,
        }
    }

    fn stake_key(account: &CardanoAccount) -> String {
        hex::encode(account.key_hash(Role::Staking, 0).unwrap())
    }

    fn cred(account: &CardanoAccount) -> StakeCredential {
        StakeCredential::AddrKeyhash(account.key_hash(Role::Staking, 0).unwrap())
    }

    #[test]
    fn the_first_delegation_registers_and_signs_with_the_stake_key() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let delegate = StakingAction::Delegate {
            pool: format!(" {LOGIC}\n"),
        };
        let result = api::stake(&account, request(&account, delegate, unregistered())).unwrap();
        assert_eq!(result.pool.as_deref(), Some(LOGIC), "the pool, read back");
        assert_eq!(result.drep, None);
        assert_eq!(
            (
                result.deposit.as_str(),
                result.refund.as_str(),
                result.withdrawal.as_str()
            ),
            ("2000000", "0", "0")
        );

        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        let pool = seedelf_core::staking::parse_pool_id(LOGIC).unwrap();
        assert_eq!(
            tx.certificates,
            vec![Certificate::StakeRegDeleg(cred(&account), pool, 2_000_000)]
        );
        // The spent UTxOs' payment keys and the stake key, nobody else.
        let mut expected = tx.payment_keys.clone();
        expected.insert(stake_key(&account));
        assert_eq!(tx.signers, expected);
        // Pure ADA first, largest first: the 3 and a 2 ADA UTxO cover the
        // deposit, the fee and the change.
        assert_eq!(result.inputs, 2);
    }

    #[test]
    fn an_account_mint_spends_the_rewards_and_the_stake_key_signs_for_them() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_crypto::derivation::seedelf_key_v1(PHRASE, 0).unwrap();
        let mint = |evaluation: Option<Value>| api::AccountMintRequest {
            network: "preprod".into(),
            params: params(),
            utxos: account_utxos(&account),
            collateral: None,
            label: "rewards".into(),
            withdrawal: Some("57475311".into()),
            invalid_hereafter: None,
            evaluation,
        };
        let draft = api::draft_account_mint(&account, sk, mint(None)).unwrap();
        let draft_tx = conway::Tx::decode_fragment(&hex::decode(&draft.draft_cbor).unwrap())
            .unwrap()
            .transaction_body;
        assert!(
            draft_tx.withdrawals.is_some(),
            "Ogmios evaluates the withdrawal too"
        );

        let evaluation = fixture("../../seedelf-core/tests/fixtures/ogmios/account_mint.json");
        let result = api::finish_account_mint(&account, sk, mint(Some(evaluation))).unwrap();
        assert_eq!(result.withdrawal, "57475311");
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        assert!(tx.signers.contains(&stake_key(&account)));
        assert_eq!(tx.withdrawals.len(), 1);
    }

    #[test]
    fn changes_pool_and_delegates_the_vote_without_a_deposit() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let other = "pool1sh4cddrln788xmnjnsqhdwj9e7th3c3ck3zjk7ny9znwj44t8he";
        let result = api::stake(
            &account,
            request(
                &account,
                StakingAction::Delegate { pool: other.into() },
                recorded(),
            ),
        )
        .unwrap();
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        assert!(matches!(
            tx.certificates[..],
            [Certificate::StakeDelegation(..)]
        ));
        assert!(
            tx.withdrawals.is_empty(),
            "a change of pool leaves the rewards"
        );
        assert_eq!(result.deposit, "0");

        // A DRep by its CIP-129 ID: Logical Mechanism's is a script.
        let result = api::stake(
            &account,
            request(
                &account,
                StakingAction::Vote {
                    drep: LOGIC_DREP.into(),
                },
                recorded(),
            ),
        )
        .unwrap();
        assert_eq!(result.drep.as_deref(), Some(LOGIC_DREP));
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        let script = seedelf_core::staking::parse_drep(LOGIC_DREP).unwrap();
        assert!(matches!(script, DRep::Script(_)));
        assert_eq!(
            tx.certificates,
            vec![Certificate::VoteDeleg(cred(&account), script)]
        );
        assert!(tx.signers.contains(&stake_key(&account)));

        // Always abstain, registering first.
        let result = api::stake(
            &account,
            request(
                &account,
                StakingAction::Vote {
                    drep: "drep_always_abstain".into(),
                },
                unregistered(),
            ),
        )
        .unwrap();
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        assert_eq!(
            tx.certificates,
            vec![Certificate::VoteRegDeleg(
                cred(&account),
                DRep::Abstain,
                2_000_000
            )]
        );
    }

    #[test]
    fn withdraws_the_rewards_and_stops_staking() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let reward_account = account.stake_address(true).unwrap().to_vec();

        let result = api::stake(
            &account,
            request(&account, StakingAction::Withdraw, recorded()),
        )
        .unwrap();
        assert_eq!(result.withdrawal, "57475311");
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        assert!(tx.certificates.is_empty());
        assert_eq!(tx.withdrawals, vec![(reward_account.clone(), 57_475_311)]);
        assert!(tx.signers.contains(&stake_key(&account)));

        let result =
            api::stake(&account, request(&account, StakingAction::Stop, recorded())).unwrap();
        assert_eq!(
            (result.refund.as_str(), result.withdrawal.as_str()),
            ("2000000", "57475311")
        );
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        assert_eq!(
            tx.certificates,
            vec![Certificate::UnReg(cred(&account), 2_000_000)]
        );
        assert_eq!(tx.withdrawals, vec![(reward_account, 57_475_311)]);
    }

    #[test]
    fn refuses_what_the_ledger_would() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let err = |action: StakingAction, state: StakeStateIn| {
            api::stake(&account, request(&account, action, state))
                .unwrap_err()
                .to_string()
        };
        let locked = StakeStateIn {
            drep: None,
            ..recorded()
        };
        assert!(err(StakingAction::Withdraw, locked.clone()).contains("voting power"));
        assert!(err(StakingAction::Stop, locked).contains("voting power"));
        assert!(err(StakingAction::Withdraw, unregistered()).contains("no rewards"));
        assert!(err(StakingAction::Stop, unregistered()).contains("isn't staking"));
        assert!(
            err(
                StakingAction::Delegate {
                    pool: LOGIC_DREP.into()
                },
                recorded()
            )
            .contains("stake pool ID")
        );
        assert!(err(StakingAction::Vote { drep: LOGIC.into() }, recorded()).contains("DRep ID"));
        let odd = StakeStateIn {
            rewards: "-1".into(),
            ..recorded()
        };
        assert!(err(StakingAction::Withdraw, odd).contains("whole number"));

        // A UTxO that isn't at its path is refused before anything is signed.
        let mut r = request(&account, StakingAction::Withdraw, recorded());
        r.utxos[0].index += 1;
        assert!(api::stake(&account, r).is_err());
    }

    #[test]
    fn a_send_spends_the_rewards_and_the_stake_key_signs_for_them() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let to = account
            .base_address(true, Role::Receive, 5)
            .unwrap()
            .to_bech32()
            .unwrap();
        let send = |withdrawal: Option<&str>| SendRequest {
            network: "preprod".into(),
            params: params(),
            utxos: account_utxos(&account),
            payments: vec![api::SendPayment {
                to: to.clone(),
                recipient: None,
                lovelace: None,
                tokens: vec![],
            }],
            withdrawal: withdrawal.map(String::from),
            note: None,
            invalid_hereafter: None,
        };
        let plain = api::account_send(&account, send(None)).unwrap();
        assert_eq!(plain.withdrawal, "0");
        let tx = signed(&account, &plain.tx_cbor, &plain.tx_hash);
        assert!(
            !tx.signers.contains(&stake_key(&account)),
            "no rewards, no stake key"
        );

        let with = api::account_send(&account, send(Some("57475311"))).unwrap();
        assert_eq!(with.withdrawal, "57475311");
        let tx = signed(&account, &with.tx_cbor, &with.tx_hash);
        assert!(tx.signers.contains(&stake_key(&account)));
        assert_eq!(tx.withdrawals.len(), 1);
        // Max sends the rewards too, less the stake key's witness in the fee.
        let more: u64 = with.payments[0].lovelace.parse::<u64>().unwrap()
            - plain.payments[0].lovelace.parse::<u64>().unwrap();
        let extra_fee: u64 = with.fee.parse::<u64>().unwrap() - plain.fee.parse::<u64>().unwrap();
        assert_eq!(more + extra_fee, 57_475_311);

        // Nothing to withdraw is no withdrawal.
        let none = api::account_send(&account, send(Some("0"))).unwrap();
        assert_eq!(none.withdrawal, "0");
    }

    #[test]
    fn reads_pool_and_drep_ids_the_way_koios_names_them() {
        let hex = "1e3105f23f2ac91b3fb4c35fa4fe301421028e356e114944e902005b";
        assert_eq!(api::pool_id(hex).unwrap(), LOGIC);
        assert_eq!(api::pool_id(LOGIC).unwrap(), LOGIC);
        assert!(api::pool_id("pool1").is_err());
        assert_eq!(api::drep_id(LOGIC_DREP).unwrap(), LOGIC_DREP);
        assert_eq!(
            api::drep_id("drep_always_no_confidence").unwrap(),
            "drep_always_no_confidence"
        );
        assert!(api::drep_id(LOGIC).is_err());
    }

    // ---- The account's own DRep (chunk 21) ----

    /// Two of preprod's live governance actions on 2026-10-04.
    const TREASURY: &str = "322066e8333d3338858a2d9fd4fdfa04d4ab5d79ef002b2296635143fac3ca79";
    const INFO: &str = "139444b23543a9a836b2b01c0057ff4300f2d25b3d94812f138b89b22d2b780d";
    /// `hashlib.blake2b(b"seedelf", digest_size=32).hexdigest()`.
    const BLAKE2B_256_SEEDELF: &str =
        "8456a35a704513f9b6cffdec05ac9ef39ebaf22ce2f882bd9fae358fda885d14";

    fn drep_hash(account: &CardanoAccount) -> String {
        hex::encode(account.key_hash(Role::Drep, 0).unwrap())
    }

    /// The account's UTxOs with enough in one of them for a DRep's deposit.
    fn rich(account: &CardanoAccount) -> Vec<PathedUtxo> {
        let mut utxos = account_utxos(account);
        utxos[0].utxo.value = "600000000".into();
        utxos
    }

    fn as_drep(
        account: &CardanoAccount,
        action: StakingAction,
        drep: Option<api::DrepStateIn>,
    ) -> api::StakingResult {
        let mut request = request(account, action, recorded());
        request.utxos = rich(account);
        request.drep = drep;
        api::stake(account, request).unwrap()
    }

    fn a_drep() -> Option<api::DrepStateIn> {
        Some(api::DrepStateIn {
            registered: true,
            deposit: "500000000".into(),
        })
    }

    #[test]
    fn the_account_names_its_drep_as_cip_105_does() {
        let account = CardanoAccount::from_phrase(
            "test walk nut penalty hip pave soap entry language right filter choice",
            0,
        )
        .unwrap();
        let drep = api::drep_of(&account).unwrap();
        assert_eq!(
            drep.id,
            "drep1y2jmg4g450lced7q9n34rq6d5vjwkm0ugx6h0894u6ur92s9txn3a"
        );
        assert_eq!(
            drep.hash,
            "a5b45515a3ff8cb7c02ce351834da324eb6dfc41b5779cb5e6b832aa"
        );
        assert_eq!(
            drep.public_key,
            "f74d7ac30513ac1825715fd0196769761fca6e7f69de33d04ef09a0c417a752b"
        );
    }

    #[test]
    fn registering_signs_with_the_drep_key_and_the_stake_key() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let me = api::drep_of(&account).unwrap();
        let result = as_drep(
            &account,
            StakingAction::DrepRegister {
                anchor: None,
                delegate: true,
            },
            None,
        );
        assert_eq!(result.drep.as_deref(), Some(me.id.as_str()));
        assert_eq!(result.deposit, "500000000");
        let tx = signed(&account, &result.tx_cbor, &result.tx_hash);
        let drep = StakeCredential::AddrKeyhash(account.key_hash(Role::Drep, 0).unwrap());
        assert_eq!(
            tx.certificates,
            vec![
                Certificate::RegDRepCert(drep, 500_000_000, pallas_primitives::Nullable::Null),
                Certificate::VoteDeleg(
                    cred(&account),
                    DRep::Key(account.key_hash(Role::Drep, 0).unwrap())
                ),
            ]
        );
        let mut expected = tx.payment_keys.clone();
        expected.insert(stake_key(&account));
        expected.insert(drep_hash(&account));
        assert_eq!(tx.signers, expected);

        // Kept apart: the DRep key alone signs, with the payment keys.
        let alone = as_drep(
            &account,
            StakingAction::DrepRegister {
                anchor: Some(api::AnchorIn {
                    url: "https://example.com/drep.jsonld".into(),
                    hash: "ab".repeat(32),
                }),
                delegate: false,
            },
            None,
        );
        let tx = signed(&account, &alone.tx_cbor, &alone.tx_hash);
        assert_eq!(tx.certificates.len(), 1);
        assert!(tx.signers.contains(&drep_hash(&account)));
        assert!(!tx.signers.contains(&stake_key(&account)));
    }

    #[test]
    fn a_vote_is_the_drep_keys_and_retiring_returns_the_deposit() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let vote = as_drep(
            &account,
            StakingAction::DrepVote {
                votes: vec![
                    api::BallotIn {
                        tx_hash: TREASURY.into(),
                        index: 0,
                        vote: "no".into(),
                    },
                    api::BallotIn {
                        tx_hash: INFO.into(),
                        index: 0,
                        vote: "yes".into(),
                    },
                ],
            },
            a_drep(),
        );
        let tx = signed(&account, &vote.tx_cbor, &vote.tx_hash);
        assert!(tx.certificates.is_empty());
        let me = conway::Voter::DRepKey(account.key_hash(Role::Drep, 0).unwrap());
        let id = |h: &str| seedelf_core::staking::gov_action_id(h, 0).unwrap();
        assert_eq!(
            tx.votes,
            vec![
                (me.clone(), id(INFO), conway::Vote::Yes),
                (me, id(TREASURY), conway::Vote::No),
            ]
        );
        let mut expected = tx.payment_keys.clone();
        expected.insert(drep_hash(&account));
        assert_eq!(tx.signers, expected);
        assert_eq!(vote.deposit, "0");

        let retire = as_drep(&account, StakingAction::DrepRetire, a_drep());
        assert_eq!(retire.refund, "500000000");
        let tx = signed(&account, &retire.tx_cbor, &retire.tx_hash);
        assert!(matches!(
            tx.certificates[..],
            [Certificate::UnRegDRepCert(_, 500_000_000)]
        ));

        // A vote that isn't one, and a DRep that isn't, are refused in words.
        let mut request = request(
            &account,
            StakingAction::DrepVote {
                votes: vec![api::BallotIn {
                    tx_hash: INFO.into(),
                    index: 0,
                    vote: "maybe".into(),
                }],
            },
            recorded(),
        );
        request.drep = a_drep();
        let err = api::stake(&account, request).unwrap_err().to_string();
        assert!(err.contains("yes, no or abstain"), "{err}");
        let not_one = request_for_retire(&account);
        assert!(
            api::stake(&account, not_one)
                .unwrap_err()
                .to_string()
                .contains("isn't a DRep")
        );
    }

    fn request_for_retire(account: &CardanoAccount) -> StakingRequest {
        request(account, StakingAction::DrepRetire, recorded())
    }

    #[test]
    fn a_profile_is_cip_119_and_hashed_as_written() {
        let file = api::drep_profile(api::ProfileRequest {
            given_name: "  Seedelf Tester ".into(),
            objectives: Some("Vote my own stake.".into()),
            motivations: Some("   ".into()),
            qualifications: None,
            do_not_list: true,
        })
        .unwrap();
        let doc: Value = serde_json::from_str(&file.file).unwrap();
        assert_eq!(doc["hashAlgorithm"], "blake2b-256");
        assert_eq!(doc["body"]["givenName"], "Seedelf Tester");
        assert_eq!(doc["body"]["objectives"], "Vote my own stake.");
        assert!(
            doc["body"].get("motivations").is_none(),
            "blank is left out"
        );
        assert_eq!(doc["body"]["doNotList"], true);
        assert_eq!(
            doc["@context"]["CIP119"],
            "https://github.com/cardano-foundation/CIPs/blob/master/CIP-0119/README.md#"
        );
        assert_eq!(
            file.hash,
            hex::encode(Hasher::<256>::hash(file.file.as_bytes()))
        );
        // blake2b-256 itself, against a value computed elsewhere (Python's hashlib).
        assert_eq!(
            hex::encode(Hasher::<256>::hash(b"seedelf")),
            BLAKE2B_256_SEEDELF
        );

        let err = |name: &str| {
            api::drep_profile(api::ProfileRequest {
                given_name: name.into(),
                objectives: None,
                motivations: None,
                qualifications: None,
                do_not_list: false,
            })
            .unwrap_err()
            .to_string()
        };
        assert!(err(" ").contains("needs a name"));
        assert!(err(&"a".repeat(81)).contains("80 characters"));
    }
}

/// The validity interval the worker asks for: `invalidHereafter` goes into
/// the body of a move-in, a send, a staking transaction and an account-paid
/// mint (its draft too), under the hash the keys sign. A request without one
/// builds none.
mod validity {
    use pallas_primitives::{Fragment, conway};
    use seedelf_core::build::tx_id;
    use seedelf_crypto::cardano::{CardanoAccount, Role};
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_wasm::api;
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    use super::move_in::account_utxos;

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    /// 2026-09-27 12:00 UTC.
    const NOW_MS: f64 = 1_790_510_400_000.0;
    /// Two hours on, on preprod.
    const SLOT: u64 = 134_834_400;

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// `request` as the worker sends it: JSON, with `invalidHereafter` when
    /// there's a slot.
    fn asked<T: DeserializeOwned>(mut request: Value, slot: Option<u64>) -> T {
        if let Some(slot) = slot {
            request["invalidHereafter"] = json!(slot);
        }
        serde_json::from_value(request).unwrap()
    }

    /// The slot a transaction stops being valid at, after checking its hash
    /// is its body's.
    fn ttl(tx_cbor: &str, tx_hash: Option<&str>) -> Option<u64> {
        let bytes = hex::decode(tx_cbor).unwrap();
        if let Some(hash) = tx_hash {
            assert_eq!(hex::encode(*tx_id(&bytes).unwrap()), hash);
        }
        conway::Tx::decode_fragment(&bytes)
            .unwrap()
            .transaction_body
            .ttl
    }

    #[test]
    fn a_slot_is_counted_from_the_time_on_each_network() {
        assert_eq!(
            api::slot_at(true, NOW_MS + 2.0 * 3_600_000.0).unwrap(),
            SLOT
        );
        // Mainnet's Chang hard fork, 2024-09-01 21:44:51 UTC.
        assert_eq!(
            api::slot_at(false, 1_725_227_091_500.0).unwrap(),
            133_660_800
        );
        for time in [f64::NAN, f64::INFINITY, -1.0] {
            assert!(api::slot_at(true, time).is_err(), "{time}");
        }
    }

    #[test]
    fn the_slot_asked_for_goes_in_every_account_transaction() {
        let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let utxos: Vec<Value> = account_utxos(&account)
            .into_iter()
            .map(|p| json!({ "utxo": p.utxo, "role": p.role, "index": p.index }))
            .collect();
        let to = account
            .base_address(true, Role::Receive, 5)
            .unwrap()
            .to_bech32()
            .unwrap();
        let base = json!({ "network": "preprod", "params": params(), "utxos": utxos });
        let request = |extra: Value| {
            let mut r = base.clone();
            r.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            r
        };
        let move_in = request(json!({ "lovelace": "10000000", "tokens": [] }));
        let send =
            request(json!({ "payments": [{ "to": to, "lovelace": "5000000", "tokens": [] }] }));
        let stake = request(json!({
            "action": { "kind": "withdraw" },
            "state": { "registered": true, "deposit": "2000000", "rewards": "57475311", "drep": "drep_always_abstain" },
        }));
        let mint = request(json!({ "label": "until" }));
        let evaluation = fixture("../../seedelf-core/tests/fixtures/ogmios/account_mint.json");

        for slot in [None, Some(SLOT)] {
            let r = api::move_in(&account, sk, asked(move_in.clone(), slot)).unwrap();
            assert_eq!(ttl(&r.tx_cbor, Some(&r.tx_hash)), slot, "move-in");

            let r = api::account_send(&account, asked(send.clone(), slot)).unwrap();
            assert_eq!(ttl(&r.tx_cbor, Some(&r.tx_hash)), slot, "send");

            let r = api::stake(&account, asked(stake.clone(), slot)).unwrap();
            assert_eq!(r.withdrawal, "57475311");
            assert_eq!(ttl(&r.tx_cbor, Some(&r.tx_hash)), slot, "staking");

            let draft = api::draft_account_mint(&account, sk, asked(mint.clone(), slot)).unwrap();
            assert_eq!(
                ttl(&draft.draft_cbor, None),
                slot,
                "the mint Ogmios measures"
            );
            let mut finish = mint.clone();
            finish["evaluation"] = evaluation.clone();
            let r = api::finish_account_mint(&account, sk, asked(finish, slot)).unwrap();
            assert_eq!(ttl(&r.tx_cbor, Some(&r.tx_hash)), slot, "mint");
        }
    }
}

/// Payments in parts over UTxOs of any shape (the owner, 1.6.0: "we know our solution works for ada only and for ada
/// plus tokens but we dont know if it works in general for any type of utxo with arbitrary amount of tokens").
mod parts_of_any_shape {
    use pallas_codec::minicbor;
    use pallas_traverse::MultiEraTx;
    use seedelf_core::assets::{Asset, Assets};
    use seedelf_core::build::{MAX_TX_SIZE, MAX_VALUE_SIZE};
    use seedelf_core::transaction::wallet_minimum_lovelace_with_assets;
    use seedelf_crypto::derivation::seedelf_key_v1;
    use seedelf_koios::koios::{Asset as Held, ProtocolParameters, UtxoResponse};
    use seedelf_wasm::api::{
        self, SeedelfPayment, TokenAmount, TransferRequest, WithdrawPayment, WithdrawRequest,
    };
    use serde_json::Value;

    const PHRASE: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    fn fixture(path: &str) -> Value {
        let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn params() -> Value {
        fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
    }

    /// The phrase's 25 ADA contract UTxO: every UTxO here is a copy of it, its own outpoint.
    fn base() -> UtxoResponse {
        serde_json::from_value(
            fixture("../extension/tests/fixtures/owned-utxos.json")["owned_utxos"][0].clone(),
        )
        .unwrap()
    }

    fn theirs() -> String {
        fixture("../../seedelf-crypto/tests/vectors/cardano_account.json")["vectors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 15)
            .unwrap()["preprod"]["receive_0"]
            .as_str()
            .unwrap()
            .to_string()
    }

    /// UTxO `n`: `lovelace` more than the least its `tokens` need in one output, as a Seedelf payment holds them.
    fn utxo(n: u64, lovelace: u64, tokens: &[TokenAmount]) -> UtxoResponse {
        let pp = ProtocolParameters::from_koios(&params()).unwrap();
        let held = tokens.iter().fold(Assets::new(), |all, t| {
            all.add(
                Asset::new(
                    t.policy_id.clone(),
                    t.asset_name.clone(),
                    t.quantity.parse().unwrap(),
                )
                .unwrap(),
            )
            .unwrap()
        });
        let least = wallet_minimum_lovelace_with_assets(&pp, held).unwrap();
        UtxoResponse {
            tx_hash: format!("{n:064x}"),
            value: (least + lovelace).to_string(),
            asset_list: Some(
                tokens
                    .iter()
                    .map(|t| Held {
                        decimals: 0,
                        quantity: t.quantity.clone(),
                        policy_id: t.policy_id.clone(),
                        asset_name: t.asset_name.clone(),
                        fingerprint: String::new(),
                    })
                    .collect(),
            ),
            ..base()
        }
    }

    /// Token `i`: its own policy and a 32-byte name, as many bytes as a token takes.
    fn token(i: u64, quantity: u64) -> TokenAmount {
        TokenAmount {
            policy_id: format!("{:056x}", 0xabc0_0000 + i),
            asset_name: format!("{:064x}", 0x1000 + i),
            quantity: quantity.to_string(),
        }
    }

    /// `n` UTxOs of `k` tokens each at the least ADA they need, as a move-in of many tokens leaves them (deposits go
    /// 20 tokens to an output); and every token they hold.
    fn bundles(n: u64, k: u64) -> (Vec<UtxoResponse>, Vec<TokenAmount>) {
        let all: Vec<TokenAmount> = (0..n * k).map(|i| token(i, 1_000 + i)).collect();
        let utxos = all
            .chunks(k as usize)
            .enumerate()
            .map(|(i, c)| utxo(i as u64 + 1, 0, c))
            .collect();
        (utxos, all)
    }

    fn ada(first: u64, n: u64, lovelace: u64) -> Vec<UtxoResponse> {
        (first..first + n).map(|i| utxo(i, lovelace, &[])).collect()
    }

    fn transfer(
        utxos: Vec<UtxoResponse>,
        lovelace: Option<u64>,
        tokens: Vec<TokenAmount>,
    ) -> TransferRequest {
        let r = fixture("../extension/tests/fixtures/transfer-preprod.json");
        TransferRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            utxos,
            payments: vec![SeedelfPayment {
                to: r["to"].as_str().unwrap().into(),
                recipient: serde_json::from_value(r["recipient"].clone()).unwrap(),
                lovelace: lovelace.map(|l| l.to_string()),
                tokens,
            }],
            classes: Default::default(),
            carry: false,
            most: false,
            seed: None,
            evaluation: None,
        }
    }

    fn withdraw(
        utxos: Vec<UtxoResponse>,
        lovelace: Option<u64>,
        tokens: Vec<TokenAmount>,
    ) -> WithdrawRequest {
        WithdrawRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            utxos,
            payments: vec![WithdrawPayment {
                to: theirs(),
                lovelace: lovelace.map(|l| l.to_string()),
                tokens,
            }],
            classes: Default::default(),
            funding: None,
            most: false,
            carry: false,
            seed: None,
            evaluation: None,
        }
    }

    /// Each part as the ledger takes it: no bigger than a transaction may be, no output's value bigger than one may
    /// be; and none spending what another does. Returns how many UTxOs they spend.
    fn sound(parts: &[(String, Vec<api::OutRef>)]) -> usize {
        let mut spent: Vec<(String, u64)> = Vec::new();
        for (cbor, inputs) in parts {
            let bytes = hex::decode(cbor).unwrap();
            assert!(bytes.len() as u64 <= MAX_TX_SIZE, "{} bytes", bytes.len());
            for output in MultiEraTx::decode(&bytes).unwrap().outputs() {
                let value = minicbor::to_vec(output.value().into_conway())
                    .unwrap()
                    .len() as u64;
                assert!(
                    value <= MAX_VALUE_SIZE,
                    "an output's value is {value} bytes"
                );
            }
            for i in inputs {
                assert!(
                    !spent.contains(&(i.tx_hash.clone(), i.tx_index)),
                    "spent twice"
                );
                spent.push((i.tx_hash.clone(), i.tx_index));
            }
        }
        spent.len()
    }

    /// Each token's total across the parts' payments.
    fn sent<'a>(tokens: impl Iterator<Item = &'a TokenAmount>) -> Vec<(String, String, u128)> {
        let mut all: Vec<(String, String, u128)> = Vec::new();
        for t in tokens {
            let q: u128 = t.quantity.parse().unwrap();
            match all
                .iter_mut()
                .find(|(p, n, _)| *p == t.policy_id && *n == t.asset_name)
            {
                Some(had) => had.2 += q,
                None => all.push((t.policy_id.clone(), t.asset_name.clone(), q)),
            }
        }
        all.sort();
        all
    }

    fn every(tokens: &[TokenAmount]) -> Vec<(String, String, u128)> {
        sent(tokens.iter())
    }

    #[test]
    fn an_amount_with_all_of_a_token_whose_utxos_hold_the_ada_goes_in_parts() {
        // The owner's test of 1.6.0: a token pool's boxes brought back, 4.5 ADA and 100 MIN each, hold most of the
        // ADA. The parts of the token sent only the least ADA it needs and kept the rest as change, so the last was
        // short: 113 ADA of 189 was refused as "Not enough ADA".
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let min = token(0, 100_000_000);
        let boxes: Vec<UtxoResponse> = (1..=42)
            .map(|i| UtxoResponse {
                value: "4500000".into(),
                ..utxo(i, 0, std::slice::from_ref(&min))
            })
            .collect();
        let all = TokenAmount {
            quantity: (100_000_000u64 * 42).to_string(),
            ..min.clone()
        };
        let asked = 113_000_000;
        let parts =
            api::build_transfer_parts(sk, transfer(boxes.clone(), Some(asked), vec![all.clone()]))
                .unwrap();
        assert_eq!(
            sound(
                &parts
                    .iter()
                    .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                    .collect::<Vec<_>>()
            ),
            42
        );
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, asked);
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(std::slice::from_ref(&all))
        );
        let parts =
            api::build_withdraw_parts(sk, withdraw(boxes, Some(asked), vec![all.clone()])).unwrap();
        sound(
            &parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect::<Vec<_>>(),
        );
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, asked);
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&[all])
        );
    }

    #[test]
    fn everything_and_max_go_in_parts_when_the_tokens_make_one_transaction_too_large() {
        // A move-in of 240 tokens leaves 12 UTxOs of 20. Everything took the largest 20 UTxOs at once, a transaction
        // of 20,397 bytes, and refused it: "Send fewer tokens" though none were asked for.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 2, 30_000_000));
        let parts = api::build_withdraw_parts(sk, withdraw(utxos.clone(), None, vec![])).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert_eq!(
            sound(
                &parts
                    .iter()
                    .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                    .collect::<Vec<_>>()
            ),
            14
        );
        assert_eq!(parts.last().unwrap().left, 0);
        // Max to a Seedelf with all the tokens: every UTxO too.
        let parts = api::build_transfer_parts(sk, transfer(utxos, None, all.clone())).unwrap();
        assert_eq!(
            sound(
                &parts
                    .iter()
                    .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                    .collect::<Vec<_>>()
            ),
            14
        );
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
    }

    #[test]
    fn a_payment_of_more_tokens_than_one_output_holds_goes_twenty_to_an_output() {
        // 160 tokens went in one output of 11,176 bytes, more than the ledger takes (max_val_size 5,000): the wallet
        // showed it as fine and the node would have refused it.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(4, 40);
        utxos.extend(ada(100, 3, 20_000_000));
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), Some(0), all.clone())).unwrap();
        assert_eq!(parts.len(), 1);
        sound(&[(parts[0].tx_cbor.clone(), parts[0].inputs.clone())]);
        assert_eq!(sent(parts[0].payments[0].tokens.iter()), every(&all));
        let parts = api::build_withdraw_parts(sk, withdraw(utxos, Some(0), all.clone())).unwrap();
        assert_eq!(parts.len(), 1);
        sound(&[(parts[0].tx_cbor.clone(), parts[0].inputs.clone())]);
        assert_eq!(sent(parts[0].payments[0].tokens.iter()), every(&all));
    }

    #[test]
    fn more_tokens_than_one_transaction_holds_go_in_parts() {
        // All 240 tokens of a move-in's 12 UTxOs: one transaction would be about 19,500 bytes, and was refused.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 2, 30_000_000));
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), Some(0), all.clone())).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        sound(
            &parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect::<Vec<_>>(),
        );
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
        let parts = api::build_withdraw_parts(sk, withdraw(utxos, Some(0), all.clone())).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        sound(
            &parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect::<Vec<_>>(),
        );
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
    }

    #[test]
    fn max_spends_every_utxo_of_ada_before_bundles_that_add_nothing() {
        // The owner's test of 1.6.0: "I send all ada to myself. But I do not get a single utxo of ada and the rest as
        // change … it skipped multi pure ada utxos and did not spend them". Max took the largest UTxOs first, a
        // move-in's bundles (each holding only the least its tokens need) ahead of small UTxOs of ADA alone; the next
        // part, all bundles, couldn't pay its fee, and Max stopped there, the ADA left unspent.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, _) = bundles(12, 20);
        let ada: Vec<UtxoResponse> = [24_000_000, 14_000_000, 2_000_000, 500_000, 500_000, 300_000]
            .iter()
            .enumerate()
            .map(|(i, extra)| utxo(200 + i as u64, *extra, &[]))
            .collect();
        utxos.extend(ada.clone());
        let parts = api::build_transfer_parts(sk, transfer(utxos.clone(), None, vec![])).unwrap();
        sound(
            &parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect::<Vec<_>>(),
        );
        let spent: Vec<&api::OutRef> = parts.iter().flat_map(|p| &p.inputs).collect();
        for u in &ada {
            assert!(
                spent.iter().any(|i| i.tx_hash == u.tx_hash),
                "left {}",
                u.value
            );
        }
        // Then every bundle too (the owner, 2026-10-21: "grab all utxos"), the part of those alone paying its fee from
        // what the part before carried forward; all the ADA paid, the tokens back with their least.
        for u in &utxos {
            assert!(
                spent.iter().any(|i| i.tx_hash == u.tx_hash),
                "left a bundle"
            );
        }
        assert_eq!(parts.last().unwrap().left, 0);
        let held: u64 = ada.iter().map(|u| u.value.parse::<u64>().unwrap()).sum();
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert!(paid > held - 3_000_000, "{paid} of {held}");
    }

    /// Each part's inputs that an earlier part made: the carry it spends, and which part made it.
    fn carries(parts: &[(String, Vec<api::OutRef>)]) -> Vec<Vec<usize>> {
        let hashes: Vec<String> = parts
            .iter()
            .map(|(cbor, _)| {
                hex::encode(
                    MultiEraTx::decode(&hex::decode(cbor).unwrap())
                        .unwrap()
                        .hash()
                        .as_ref(),
                )
            })
            .collect();
        parts
            .iter()
            .map(|(_, inputs)| {
                inputs
                    .iter()
                    .filter_map(|i| hashes.iter().position(|h| *h == i.tx_hash))
                    .collect()
            })
            .collect()
    }

    /// What `cbor`'s output `index` holds: ADA, and how many kinds of token; and whether the wallet's key owns it.
    fn output_of(cbor: &str, index: u64, sk: blstrs::Scalar) -> (u64, usize, bool) {
        let bytes = hex::decode(cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let output = tx.outputs()[index as usize].clone();
        let owned = match output.datum() {
            Some(pallas_primitives::conway::PseudoDatumOption::Data(d)) => {
                seedelf_koios::koios::register_of_datum(d.raw_cbor())
                    .is_some_and(|r| r.is_owned(sk).unwrap_or(false))
            }
            _ => false,
        };
        let kinds = output
            .value()
            .assets()
            .iter()
            .map(|p| p.assets().len())
            .sum();
        (output.value().coin(), kinds, owned)
    }

    #[test]
    fn a_part_of_tokens_with_no_ada_left_spends_what_the_part_before_carried() {
        // Test wallet A (1.6.0, item 10): all 240 tokens of a move-in's 12 bundles, each at exactly its least, and one
        // big UTxO of ADA. Three parts by size; the first took the big UTxO and kept its ADA as change no other part
        // could spend, so the rest couldn't pay their fees and it was refused with 409 ADA in the balance. Now the
        // parts after the first chain: each spends the ADA the one before carried forward to the wallet's own
        // register, as an output of ADA alone.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 1, 409_000_000));
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), Some(0), all.clone())).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert_eq!(sound(&built), utxos.len() + parts.len() - 1);
        let carried = carries(&built);
        assert!(carried[0].is_empty());
        for (n, from) in carried.iter().enumerate().skip(1) {
            assert_eq!(
                from,
                &vec![n - 1],
                "part {n} spends the carry of the part right before it"
            );
            let carry = parts[n]
                .inputs
                .iter()
                .find(|i| i.tx_hash == parts[n - 1].tx_hash)
                .unwrap();
            let (lovelace, kinds, owned) = output_of(&parts[n - 1].tx_cbor, carry.tx_index, sk);
            assert_eq!(
                (kinds, owned),
                (0, true),
                "an output of ADA alone at the wallet's own register"
            );
            assert!(
                lovelace > 300_000_000,
                "the big UTxO's ADA goes forward: {lovelace}"
            );
        }
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
        // Each part but the last pays its tokens with the least ADA they need, the last what's still owed.
        let pp = ProtocolParameters::from_koios(&params()).unwrap();
        for p in &parts[..parts.len() - 1] {
            let tokens = p.payments[0].tokens.iter().fold(Assets::new(), |all, t| {
                all.add(
                    Asset::new(
                        t.policy_id.clone(),
                        t.asset_name.clone(),
                        t.quantity.parse().unwrap(),
                    )
                    .unwrap(),
                )
                .unwrap()
            });
            assert_eq!(
                p.payments[0].lovelace,
                seedelf_core::build::minimum_seedelf_payment(&pp, &tokens)
                    .unwrap()
                    .to_string()
            );
        }
        // Max over the same: every UTxO, the last paying all the ADA.
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), None, all.clone())).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert_eq!(sound(&built), utxos.len() + parts.len() - 1);
        assert!(carries(&built).iter().skip(1).all(|from| from.len() == 1));
        assert_eq!(parts.last().unwrap().left, 0);
        assert!(parts.iter().all(|p| p.max));
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
    }

    #[test]
    fn a_chain_starts_at_the_first_part_when_the_ada_sits_with_the_tokens() {
        // Test wallet A as it really was (1.6.0, item 10b, found live): its 2,621 ADA in a UTxO holding 19 of the 400
        // tokens sent, behind 19 bundles of 20 at exactly their least. The parts took the holders of the most tokens
        // first, so no part could pay its fee and none could start a chain: refused. Now the part that couldn't go
        // starts it, the holders adding the most ADA first.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let all: Vec<TokenAmount> = (0..400).map(|i| token(i, 1_000_000)).collect();
        let mut utxos: Vec<UtxoResponse> = all[..380]
            .chunks(20)
            .enumerate()
            .map(|(i, c)| utxo(i as u64 + 1, 0, c))
            .collect();
        let mut rich = all[380..399].to_vec();
        rich.push(token(1_000, 1_000_000));
        utxos.push(utxo(50, 2_616_000_000, &rich));
        utxos.push(utxo(51, 300_000, &all[399..]));
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), Some(0), all.clone())).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(parts.len() >= 2, "{}", parts.len());
        sound(&built);
        assert!(
            carries(&built).iter().any(|from| !from.is_empty()),
            "some part spends a carry"
        );
        assert_eq!(
            sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
            every(&all)
        );
        // Max over the same: every UTxO.
        let parts =
            api::build_transfer_parts(sk, transfer(utxos.clone(), None, all.clone())).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert_eq!(sound(&built), utxos.len() + parts.len() - 1);
        assert_eq!(parts.last().unwrap().left, 0);
    }

    #[test]
    fn a_chained_part_spends_no_bundle_whose_tokens_stay() {
        // A carry part filled its room by worth, so bundles of tokens not sent, each at its least, rode along: fees,
        // size and change outputs for nothing, and sometimes a part more (1.6.0 review, carry-part-fills-room).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        for (n, k) in [(20, 10), (30, 16)] {
            let (mut utxos, all) = bundles(n, 20);
            let kept = utxos[k as usize..].to_vec();
            utxos.extend(ada(100, 1, 409_000_000));
            let tokens = all[..k as usize * 20].to_vec();
            let parts =
                api::build_transfer_parts(sk, transfer(utxos.clone(), Some(0), tokens.clone()))
                    .unwrap();
            let built: Vec<(String, Vec<api::OutRef>)> = parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect();
            assert!(carries(&built).iter().any(|from| !from.is_empty()));
            sound(&built);
            assert!(!spends_any(parts.iter().map(|p| &p.inputs), &kept));
            assert_eq!(
                sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
                every(&tokens)
            );
            let parts =
                api::build_withdraw_parts(sk, withdraw(utxos, Some(0), tokens.clone())).unwrap();
            sound(
                &parts
                    .iter()
                    .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                    .collect::<Vec<_>>(),
            );
            assert!(!spends_any(parts.iter().map(|p| &p.inputs), &kept));
            assert_eq!(
                sent(parts.iter().flat_map(|p| &p.payments[0].tokens)),
                every(&tokens)
            );
        }
    }

    /// A part's payment: its lovelace and tokens.
    type Paid = (u64, Vec<TokenAmount>);

    /// That an amount's parts end once it's paid: none after those before it sent every token asked and `asked`
    /// lovelace.
    fn none_after_paid(paid: &[Paid], asked: u64, tokens: &[TokenAmount]) {
        for n in 1..paid.len() {
            let lovelace: u64 = paid[..n].iter().map(|(l, _)| l).sum();
            assert!(
                lovelace < asked || sent(paid[..n].iter().flat_map(|(_, t)| t)) != every(tokens),
                "part {n} pays after the payment was all paid"
            );
        }
    }

    fn assets(tokens: &[TokenAmount]) -> Assets {
        tokens.iter().fold(Assets::new(), |all, t| {
            all.add(
                Asset::new(
                    t.policy_id.clone(),
                    t.asset_name.clone(),
                    t.quantity.parse().unwrap(),
                )
                .unwrap(),
            )
            .unwrap()
        })
    }

    #[test]
    fn a_chain_ends_with_the_part_that_sends_the_last_of_the_tokens() {
        // Bounty report, 2026-11-14: a chain's part that sent the last of the tokens carried its ADA forward as
        // every part but the last does, and the chain went on to one more part, an output of ADA alone to the
        // recipient (its least, about 1 ₳) and a fee, neither asked for; the review called the total the least the
        // tokens need. Here each token sent is held most by a bundle of 20 at its least, which parts that each pay
        // their own fee take first and can't pay a fee with, and a little of each by the UTxO holding the ADA,
        // which a chain takes first: its first part sends them all (from 10 tokens; fewer go in one transaction).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let pp = ProtocolParameters::from_koios(&params()).unwrap();
        let to = pallas_addresses::Address::from_bech32(&theirs()).unwrap();
        for n in [10u64, 30] {
            let sold: Vec<TokenAmount> = (0..n).map(|i| token(i, 2)).collect();
            let mut utxos: Vec<UtxoResponse> = (0..n)
                .map(|i| {
                    let mut held = vec![token(i, 5_000)];
                    held.extend((0..19).map(|j| token(20_000 + i * 100 + j, 3)));
                    utxo(i + 1, 0, &held)
                })
                .collect();
            utxos.push(utxo(900, 300_000_000, &sold));
            for to_seedelf in [true, false] {
                let least = |tokens: &[TokenAmount]| {
                    if to_seedelf {
                        seedelf_core::build::minimum_seedelf_payment(&pp, &assets(tokens)).unwrap()
                    } else {
                        seedelf_core::build::minimum_address_payment(&pp, &to, &assets(tokens))
                            .unwrap()
                    }
                };
                // Nothing but the tokens; a lovelace past their least, short of what an output of ADA alone holds;
                // and more than that.
                for asked in [0, least(&sold) + 1, least(&sold) + 20_000_000] {
                    let case = format!("{n} tokens, to a Seedelf {to_seedelf}, asked {asked}");
                    let (paid, built): (Vec<Paid>, Vec<(String, Vec<api::OutRef>)>) = if to_seedelf
                    {
                        api::build_transfer_parts(
                            sk,
                            transfer(utxos.clone(), Some(asked), sold.clone()),
                        )
                        .unwrap()
                        .into_iter()
                        .map(|p| {
                            let pay = &p.payments[0];
                            (
                                (pay.lovelace.parse().unwrap(), pay.tokens.clone()),
                                (p.tx_cbor, p.inputs),
                            )
                        })
                        .unzip()
                    } else {
                        api::build_withdraw_parts(
                            sk,
                            withdraw(utxos.clone(), Some(asked), sold.clone()),
                        )
                        .unwrap()
                        .into_iter()
                        .map(|p| {
                            let pay = &p.payments[0];
                            (
                                (pay.lovelace.parse().unwrap(), pay.tokens.clone()),
                                (p.tx_cbor, p.inputs),
                            )
                        })
                        .unzip()
                    };
                    sound(&built);
                    none_after_paid(&paid, asked, &sold);
                    assert!(
                        paid.iter().all(|(_, t)| !t.is_empty()),
                        "{case}: a part of ADA alone"
                    );
                    assert_eq!(
                        sent(paid.iter().flat_map(|(_, t)| t)),
                        every(&sold),
                        "{case}"
                    );
                    let total: u64 = paid.iter().map(|(l, _)| l).sum();
                    // The leasts of the parts that send tokens: a part of ADA alone's own least would count what it
                    // overpays on both sides (1.9.1's release review, tests#4).
                    let leasts: u64 = paid
                        .iter()
                        .filter(|(_, t)| !t.is_empty())
                        .map(|(_, t)| least(t))
                        .sum();
                    assert_eq!(total, asked.max(leasts), "{case}: paid what was asked");
                    // And the plan: one transaction, paying the tokens' least where that's more than was asked (1.9.1's
                    // review of its fixes, r2-tests#3: the bound above grows with the plan's own split).
                    assert_eq!(paid.len(), 1, "{case}: one part");
                    assert_eq!(total, asked.max(least(&sold)), "{case}: one part's least");
                }
            }
        }
    }

    #[test]
    fn parts_that_can_each_pay_their_own_fee_stay_apart() {
        // Chains only where needed (the owner, 2026-10-21): a part waits for the one before to be on chain, so where
        // each part has ADA of its own, none spends another's output.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 4, 30_000_000));
        let parts = api::build_transfer_parts(sk, transfer(utxos, Some(0), all)).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(carries(&built).iter().all(Vec::is_empty));
    }

    #[test]
    fn a_withdrawal_carried_forward_pays_its_tokens_with_their_least_and_carries_the_rest() {
        // WithdrawRequest's carry, as a chain's part asks it: exactly the UTxOs given, the payment's tokens with
        // their least, a funding's collateral beside it, and the rest in one output of ADA alone to the wallet.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(2, 20);
        utxos.extend(ada(100, 1, 100_000_000));
        let mut r = withdraw(utxos.clone(), Some(0), all[..20].to_vec());
        r.payments.push(WithdrawPayment {
            to: theirs(),
            lovelace: Some("5000000".into()),
            tokens: vec![],
        });
        r.funding = Some(Default::default());
        r.carry = true;
        let part = api::build_withdraw(sk, r).unwrap();
        assert_eq!(part.inputs.len(), utxos.len(), "exactly the UTxOs given");
        let pp = ProtocolParameters::from_koios(&params()).unwrap();
        let to = pallas_addresses::Address::from_bech32(&theirs()).unwrap();
        let tokens = all[..20].iter().fold(Assets::new(), |a, t| {
            a.add(
                Asset::new(
                    t.policy_id.clone(),
                    t.asset_name.clone(),
                    t.quantity.parse().unwrap(),
                )
                .unwrap(),
            )
            .unwrap()
        });
        assert_eq!(
            part.payments[0].lovelace,
            seedelf_core::build::minimum_address_payment(&pp, &to, &tokens)
                .unwrap()
                .to_string()
        );
        assert_eq!(part.payments[1].lovelace, "5000000");
        // The other bundle's 20 tokens stay as change with their least; everything else is the carry.
        assert_eq!(part.change_tokens, 20);
        let tx = MultiEraTx::decode(&hex::decode(&part.tx_cbor).unwrap())
            .unwrap()
            .outputs()
            .len();
        let carried: Vec<(u64, usize, bool)> = (0..tx as u64)
            .map(|i| output_of(&part.tx_cbor, i, sk))
            .filter(|(_, kinds, owned)| *owned && *kinds == 0)
            .collect();
        assert_eq!(carried.len(), 1, "one output of ADA alone to the wallet");
        assert!(carried[0].0 > 90_000_000, "{}", carried[0].0);
    }

    /// Every UTxO of `utxos` of history `id`, as the worker gives it (activity.ts `classes`).
    fn of_history(utxos: &[UtxoResponse], id: &str, origin: &str) -> api::Classes {
        utxos
            .iter()
            .map(|u| {
                (
                    format!("{}#{}", u.tx_hash, u.tx_index),
                    api::ClassIn {
                        id: id.into(),
                        origin: origin.into(),
                    },
                )
            })
            .collect()
    }

    /// A session's funding of `tokens` from `utxos` into a one-time account (`theirs()` stands in), with the
    /// account's 5 ₳ collateral beside it, as sessions.ts asks for one.
    fn funding(utxos: Vec<UtxoResponse>, tokens: Vec<TokenAmount>) -> WithdrawRequest {
        let mut r = withdraw(utxos, Some(0), tokens);
        r.payments.push(WithdrawPayment {
            to: theirs(),
            lovelace: Some("5000000".into()),
            tokens: vec![],
        });
        r.funding = Some(api::Funding {
            session: Some("session:9".into()),
        });
        r
    }

    /// `n` UTxOs at exactly their least, each holding one token sold and 19 kept; and the tokens sold.
    fn one_sold_in_each(first: u64, n: u64) -> (Vec<UtxoResponse>, Vec<TokenAmount>) {
        let sold: Vec<TokenAmount> = (first..first + n).map(|i| token(i, 1)).collect();
        let utxos = sold
            .iter()
            .zip(first..)
            .map(|(t, i)| {
                let mut held = vec![t.clone()];
                held.extend((0..19).map(|j| token(10_000 + i * 100 + j, 7)));
                utxo(i + 1, 0, &held)
            })
            .collect();
        (utxos, sold)
    }

    /// How many outputs of each part pay the one-time account 5 ₳ of ADA alone: its collateral.
    fn collaterals(parts: &[api::WithdrawResult]) -> Vec<usize> {
        parts
            .iter()
            .map(|p| {
                MultiEraTx::decode(&hex::decode(&p.tx_cbor).unwrap())
                    .unwrap()
                    .outputs()
                    .iter()
                    .filter(|o| {
                        o.address().unwrap().to_bech32().unwrap() == theirs()
                            && o.value().coin() == 5_000_000
                            && o.value().assets().is_empty()
                    })
                    .count()
            })
            .collect()
    }

    #[test]
    fn a_funding_in_three_parts_or_a_chain_pays_the_accounts_collateral_once() {
        // The collateral goes in the payment's first part alone (`in_parts`' `first`, `chained`'s `starts`); only a
        // funding in two parts was tested, so paying it in a middle part, or in every part of a chain, went unseen
        // (1.6.0 review, untested-funding-collateral-once).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let spent = |parts: &[api::WithdrawResult]| {
            sound(
                &parts
                    .iter()
                    .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                    .collect::<Vec<_>>(),
            )
        };

        // A token spread over 50 UTxOs with ADA to spare: three parts, each paying its own way.
        let min = token(0, 100);
        let utxos: Vec<UtxoResponse> = (1..=50)
            .map(|i| utxo(i, 2_000_000, std::slice::from_ref(&min)))
            .collect();
        let all = TokenAmount {
            quantity: (100 * 50).to_string(),
            ..min.clone()
        };
        let parts = api::build_withdraw_parts(sk, funding(utxos, vec![all])).unwrap();
        assert!(parts.len() >= 3, "{}", parts.len());
        spent(&parts);
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(carries(&built).iter().all(Vec::is_empty));
        assert_eq!(collaterals(&parts)[0], 1);
        assert_eq!(collaterals(&parts).iter().sum::<usize>(), 1);

        // Bundles at their least and one UTxO of ADA alone: a chain from the first part.
        let (mut utxos, sold) = one_sold_in_each(0, 60);
        utxos.push(utxo(5_000, 100_000_000, &[]));
        let parts = api::build_withdraw_parts(sk, funding(utxos, sold)).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        spent(&parts);
        let chained = carries(&built);
        assert!(chained[0].is_empty() && chained[1..].iter().all(|c| c.len() == 1));
        assert!(parts.len() >= 3, "{}", parts.len());
        assert_eq!(collaterals(&parts)[0], 1);
        assert_eq!(collaterals(&parts).iter().sum::<usize>(), 1);

        // The same after a first part that pays its own way: a chain from the second, which pays none.
        let mut utxos: Vec<UtxoResponse> = (0..20)
            .map(|i| utxo(20_000 + i, 3_000_000, &[token(20_000 + i, 1)]))
            .collect();
        let mut sold: Vec<TokenAmount> = (0..20).map(|i| token(20_000 + i, 1)).collect();
        let (bundled, more) = one_sold_in_each(0, 60);
        utxos.extend(bundled);
        sold.extend(more);
        utxos.push(utxo(5_000, 100_000_000, &[]));
        let parts = api::build_withdraw_parts(sk, funding(utxos, sold)).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        spent(&parts);
        let chained = carries(&built);
        assert!(
            chained[0].is_empty() && chained[1].is_empty() && chained[2].len() == 1,
            "{chained:?}"
        );
        assert_eq!(collaterals(&parts)[0], 1);
        assert_eq!(collaterals(&parts).iter().sum::<usize>(), 1);
    }

    #[test]
    fn an_amount_whose_token_takes_three_parts_or_more_pays_what_was_asked() {
        // 1.9.1's release review, shapes#1: a part that could pay more than was owed left the parts after it one
        // output's least, but the token still owed went in two parts or more, each paying its own least, so each part
        // past the second paid one least too many: 90 Lovejoin boxes of this token (4.5 ₳ and 100 of it each) and
        // 50 ₳ went as five parts paying 55.28 ₳, and the review showed that. Now each part leaves the leasts of the
        // parts after it.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let pp = ProtocolParameters::from_koios(&params()).unwrap();
        let to = pallas_addresses::Address::from_bech32(&theirs()).unwrap();
        let min = token(0, 100);
        for boxes in [61u64, 90] {
            let utxos: Vec<UtxoResponse> = (1..=boxes)
                .map(|i| UtxoResponse {
                    value: "4500000".into(),
                    ..utxo(i, 0, std::slice::from_ref(&min))
                })
                .collect();
            let all = vec![TokenAmount {
                quantity: (100 * boxes).to_string(),
                ..min.clone()
            }];
            for to_seedelf in [true, false] {
                let paid: Vec<(u64, Vec<TokenAmount>)> = if to_seedelf {
                    api::build_transfer_parts(
                        sk,
                        transfer(utxos.clone(), Some(50_000_000), all.clone()),
                    )
                    .unwrap()
                    .iter()
                    .map(|p| {
                        (
                            p.payments[0].lovelace.parse().unwrap(),
                            p.payments[0].tokens.clone(),
                        )
                    })
                    .collect()
                } else {
                    api::build_withdraw_parts(
                        sk,
                        withdraw(utxos.clone(), Some(50_000_000), all.clone()),
                    )
                    .unwrap()
                    .iter()
                    .map(|p| {
                        (
                            p.payments[0].lovelace.parse().unwrap(),
                            p.payments[0].tokens.clone(),
                        )
                    })
                    .collect()
                };
                let least = |tokens: &[TokenAmount]| {
                    if to_seedelf {
                        seedelf_core::build::minimum_seedelf_payment(&pp, &assets(tokens)).unwrap()
                    } else {
                        seedelf_core::build::minimum_address_payment(&pp, &to, &assets(tokens))
                            .unwrap()
                    }
                };
                let case = format!("{boxes} boxes, to a Seedelf {to_seedelf}");
                assert!(paid.len() >= 3, "{case}: {} parts", paid.len());
                assert_eq!(
                    sent(paid.iter().flat_map(|(_, t)| t)),
                    every(&all),
                    "{case}"
                );
                let leasts: u64 = paid
                    .iter()
                    .filter(|(_, t)| !t.is_empty())
                    .map(|(_, t)| least(t))
                    .sum();
                let total: u64 = paid.iter().map(|(l, _)| l).sum();
                assert_eq!(
                    total,
                    50_000_000u64.max(leasts),
                    "{case}: paid what was asked"
                );
            }
        }
    }

    #[test]
    fn a_second_plan_goes_only_in_no_more_parts_or_carries() {
        // 1.9.1's last look, last#3: where a part's smaller payment would leave its change under an output's least
        // (r2-planner#1's windows), `reserving`'s second plan chains or splits into one more part, and only its guard,
        // no more parts and no more carries, keeps the payment as the first plan made it. No test reached the guard.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let min = token(0, 100);
        let boxes = |n: u64| -> Vec<UtxoResponse> {
            (1..=n)
                .map(|i| UtxoResponse {
                    value: "4500000".into(),
                    ..utxo(i, 0, std::slice::from_ref(&min))
                })
                .collect()
        };
        let all = |n: u64| {
            vec![TokenAmount {
                quantity: (100 * n).to_string(),
                ..min.clone()
            }]
        };
        // 90 boxes and 95 ₳ to a Seedelf, in a window: no part waits on another, and it pays at least what was asked.
        let parts =
            api::build_transfer_parts(sk, transfer(boxes(90), Some(95_000_000), all(90))).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(
            carries(&built).iter().all(Vec::is_empty),
            "90 boxes and 95 ₳: a part waits on another"
        );
        let total: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert!(total >= 95_000_000, "90 boxes and 95 ₳: paid {total}");
        // 100 boxes and one 10 ₳ UTxO of ADA alone, at 95 ₳: the second plan would be a sixth part.
        let mut utxos = boxes(100);
        utxos.push(utxo(5_000, 10_000_000, &[]));
        let parts =
            api::build_transfer_parts(sk, transfer(utxos, Some(95_000_000), all(100))).unwrap();
        assert_eq!(parts.len(), 5, "100 boxes and a UTxO of ADA alone at 95 ₳");
    }

    #[test]
    fn a_carry_no_later_part_spends_counts_as_its_parts_change() {
        // 1.9.1's release review, chain-rust#1, critic#3 and ts-parts#1: a chain's last part, over the carry and what's
        // left, spends as few of them as pay, so it can leave the first part's carry unspent. That carry is change, an
        // output of ADA alone to the wallet's own key, but no part's figure counted it: a funding's privacy note named
        // 2.09 ₳ of private change tied to the one-time account where 3.59 ₳ was, in the first shape here.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let spends = |p: &api::WithdrawResult, c: &UtxoResponse| {
            p.inputs
                .iter()
                .any(|i| i.tx_hash == c.tx_hash && i.tx_index == c.tx_index)
        };
        let check = |utxos: &[UtxoResponse], parts: &[api::WithdrawResult], case: &str| {
            for (n, p) in parts.iter().enumerate() {
                if let Some(c) = &p.carry {
                    assert!(
                        parts[n + 1..].iter().any(|q| spends(q, c)),
                        "{case}: part {n} carries what no later part spends"
                    );
                }
                // Every output back into the Seedelf balance is change but a carry a later part spends (1.9.1's
                // review of its fixes, r2-planner#2: a kept carry's output went uncounted, and no test saw it).
                let back = MultiEraTx::decode(&hex::decode(&p.tx_cbor).unwrap())
                    .unwrap()
                    .outputs()
                    .iter()
                    .filter(|o| o.address().unwrap().to_bech32().unwrap() != theirs())
                    .count();
                assert_eq!(
                    p.change_outputs,
                    back - usize::from(p.carry.is_some()),
                    "{case}: part {n}'s change outputs"
                );
            }
            // So what the parts spend of the Seedelf balance is what they pay, their fees and the change they count.
            let held: u64 = utxos
                .iter()
                .filter(|u| parts.iter().any(|p| spends(p, u)))
                .map(|u| u.value.parse::<u64>().unwrap())
                .sum();
            let counted: u64 = parts
                .iter()
                .map(|p| {
                    p.payments
                        .iter()
                        .map(|q| q.lovelace.parse::<u64>().unwrap())
                        .sum::<u64>()
                        + p.fee.total.parse::<u64>().unwrap()
                        + p.change_lovelace.parse::<u64>().unwrap()
                })
                .sum();
            assert_eq!(held, counted, "{case}");
        };
        // A move-in's 12 bundles of 20 tokens at their least and 3 ₳ more, all 240 tokens funded.
        let (mut utxos, all) = bundles(12, 20);
        utxos.push(utxo(500, 3_000_000, &[]));
        let parts = api::build_withdraw_parts(sk, funding(utxos.clone(), all)).unwrap();
        check(&utxos, &parts, "a move-in's bundles, funded");
        // 22 tokens, 2 of each: each held most by a bundle of it and 7 others at their least, and 2 of each by one more
        // UTxO at its least. Funded, it left a carry of 2.17 ₳; withdrawn, one of 7.18 ₳.
        let sold: Vec<TokenAmount> = (0..22).map(|i| token(i, 2)).collect();
        let mut utxos: Vec<UtxoResponse> = (0..22)
            .map(|i| {
                let mut held = vec![token(i, 5_000)];
                held.extend((0..7).map(|j| token(20_000 + i * 100 + j, 3)));
                utxo(i + 1, 0, &held)
            })
            .collect();
        utxos.push(utxo(900, 0, &sold));
        let parts = api::build_withdraw_parts(sk, funding(utxos.clone(), sold.clone())).unwrap();
        check(&utxos, &parts, "22 bundles of 8, funded");
        let parts = api::build_withdraw_parts(sk, withdraw(utxos.clone(), Some(0), sold)).unwrap();
        check(&utxos, &parts, "22 bundles of 8, withdrawn");
    }

    #[test]
    fn a_funding_whose_chain_ends_at_its_first_part_pays_the_accounts_collateral() {
        // The bounty report's shape as a session's funding: the chain's first part sends every token and, since
        // #384, is its last (`chained`'s amount-first, told `starts`), so it pays the one-time account's collateral
        // beside them, once. No test reached that part (1.9.1's release review, tests#2).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let sold: Vec<TokenAmount> = (0..10).map(|i| token(i, 2)).collect();
        let mut utxos: Vec<UtxoResponse> = (0..10)
            .map(|i| {
                let mut held = vec![token(i, 5_000)];
                held.extend((0..19).map(|j| token(20_000 + i * 100 + j, 3)));
                utxo(i + 1, 0, &held)
            })
            .collect();
        utxos.push(utxo(900, 300_000_000, &sold));
        let parts = api::build_withdraw_parts(sk, funding(utxos, sold)).unwrap();
        assert_eq!(collaterals(&parts), vec![1]);
    }

    #[test]
    fn an_amount_the_balance_cant_pay_is_refused_never_paid_in_part() {
        // A chain with no tokens left to send carries at every part, each paying the recipient an output of ADA alone
        // at its least, and ends only once what's owed is paid (`chained`'s `owed == 0`), never because no token is
        // left: 150 ₳ asked here of about 117 ₳ the balance can spend, which a chain that stopped at its first carry
        // "paid" with 1.46 ₳ to a Seedelf, 0.98 ₳ to an address. Only the ignored parts suite guarded it (1.9.1's
        // release review, tests#3).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut utxos: Vec<UtxoResponse> = (0..25)
            .map(|i| {
                let held: Vec<TokenAmount> =
                    (0..30).map(|j| token(1_000 + i * 100 + j, 7)).collect();
                utxo(i + 1, 500_000, &held)
            })
            .collect();
        utxos.extend(ada(500, 5, 20_000_000));
        let asked = Some(150_000_000);
        assert!(api::build_transfer_parts(sk, transfer(utxos.clone(), asked, vec![])).is_err());
        assert!(api::build_withdraw_parts(sk, withdraw(utxos, asked, vec![])).is_err());
    }

    #[test]
    fn several_recipients_go_in_one_transaction_or_not_at_all() {
        // Chunk 51, t1e#3: parts pay one recipient (and a session's funding its collateral beside it, in the first).
        // Several at once that one transaction can't take are refused in its words: planned in parts, each part paid
        // the first recipient alone, and the second, named in the request, was never paid. 150 ₳ each to two, of 40
        // UTxOs of 10 ₳.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let utxos = ada(1, 40, 10_000_000);
        let too_much = |e: &anyhow::Error| {
            seedelf_core::build::is_too_many(e) || seedelf_core::build::is_too_large(e)
        };
        let mut to_two = withdraw(utxos.clone(), Some(150_000_000), vec![]);
        to_two.payments.push(to_two.payments[0].clone());
        let e = api::build_withdraw_parts(sk, to_two).err().unwrap();
        assert!(too_much(&e), "{e}");
        let mut to_two = transfer(utxos, Some(150_000_000), vec![]);
        to_two.payments.push(to_two.payments[0].clone());
        let e = api::build_transfer_parts(sk, to_two).err().unwrap();
        assert!(too_much(&e), "{e}");
    }

    #[test]
    fn a_chained_parts_carry_keeps_the_history_of_the_part_that_made_it() {
        // A chained part spends the carry, an output of the part before it, which no history the worker sends
        // names: it read as money of no history, so the review said a payment of money made private from one
        // account merged it with money the wallet has no history for (1.6.0 review, carry-has-no-history).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 1, 409_000_000));
        let mut r = transfer(utxos.clone(), Some(0), all.clone());
        r.classes = of_history(&utxos, "public:0", "own");
        let parts = api::build_transfer_parts(sk, r).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        assert!(carries(&built).iter().any(|from| !from.is_empty()));
        for p in &parts {
            assert!(p.classes_mixed.is_empty(), "{:?}", p.classes_mixed);
        }
        // Max over the same.
        let mut r = transfer(utxos.clone(), None, all.clone());
        r.classes = of_history(&utxos, "public:0", "own");
        let parts = api::build_transfer_parts(sk, r).unwrap();
        for p in &parts {
            assert!(p.classes_mixed.is_empty(), "{:?}", p.classes_mixed);
        }

        // A funding's chain, all of it received: the same.
        let (mut utxos, sold) = one_sold_in_each(0, 60);
        utxos.push(utxo(5_000, 100_000_000, &[]));
        let mut r = funding(utxos.clone(), sold);
        r.classes = of_history(&utxos, "received:ab", "received");
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert!(parts.len() >= 3, "{}", parts.len());
        for p in &parts {
            assert!(p.classes_mixed.is_empty(), "{:?}", p.classes_mixed);
        }

        // Two accounts' money: once a part spent both, its carry is both accounts', never Unknown.
        let (mut utxos, all) = bundles(12, 20);
        utxos.extend(ada(100, 1, 409_000_000));
        let mut classes = of_history(&utxos[..7], "public:1", "own");
        classes.extend(of_history(&utxos[7..], "public:0", "own"));
        let mut r = transfer(utxos.clone(), Some(0), all.clone());
        r.classes = classes;
        let parts = api::build_transfer_parts(sk, r).unwrap();
        let mixed: Vec<&String> = parts.iter().flat_map(|p| &p.classes_mixed).collect();
        assert!(mixed.iter().all(|c| !c.contains("unknown")), "{mixed:?}");
    }

    /// Whether any of `parts` spends a UTxO of `utxos`.
    fn spends_any<'a>(
        parts: impl IntoIterator<Item = &'a Vec<api::OutRef>>,
        utxos: &[UtxoResponse],
    ) -> bool {
        parts.into_iter().flatten().any(|i| {
            utxos
                .iter()
                .any(|u| u.tx_hash == i.tx_hash && u.tx_index == i.tx_index)
        })
    }

    #[test]
    fn parts_keep_histories_apart_where_money_of_one_history_pays() {
        // Parts picked by what each UTxO adds alone, a funding's by its order without the tiers that keep boxes last,
        // so they merged histories that one history's money paid on its own (1.6.0 review,
        // parts-pick-by-worth-not-history).
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();

        // 40 × 10 ₳ made private from account 2, and a payment of 15 ₳ received: 300 ₳ goes in parts of the
        // account's money alone, never tying the payment to it.
        let own = ada(1, 40, 10_000_000);
        let received = vec![utxo(500, 15_000_000, &[])];
        let utxos = [own.clone(), received.clone()].concat();
        let mut classes = of_history(&own, "public:1", "own");
        classes.extend(of_history(&received, "received:aa", "received"));
        let mut r = transfer(utxos.clone(), Some(300_000_000), vec![]);
        r.classes = classes.clone();
        let parts = api::build_transfer_parts(sk, r).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert!(!spends_any(parts.iter().map(|p| &p.inputs), &received));
        assert!(parts.iter().all(|p| p.classes_mixed.is_empty()));
        let mut r = withdraw(utxos, Some(300_000_000), vec![]);
        r.classes = classes;
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert!(!spends_any(parts.iter().map(|p| &p.inputs), &received));
        assert!(parts.iter().all(|p| p.classes_mixed.is_empty()));

        // A funding of 250 ₳ from 30 × 10 ₳ of the account's money and 25 boxes back from Lovejoin: no box, where
        // the account's money pays (boxes last, as one transaction's funding takes them).
        let own = ada(1, 30, 10_000_000);
        let boxes = ada(100, 25, 10_000_000);
        let utxos = [own.clone(), boxes.clone()].concat();
        let mut classes = of_history(&own, "public:0", "own");
        for b in &boxes {
            classes.extend(of_history(
                std::slice::from_ref(b),
                &format!("box:{}", b.tx_hash),
                "lovejoin",
            ));
        }
        let mut r = funding(utxos, vec![]);
        r.payments[0].lovelace = Some("250000000".into());
        r.classes = classes;
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert!(!spends_any(parts.iter().map(|p| &p.inputs), &boxes));
        assert_eq!(collaterals(&parts).iter().sum::<usize>(), 1);

        // Two accounts' money, where the one with more pays alone: that one's alone.
        let first = ada(1, 25, 10_000_000);
        let second = ada(100, 40, 10_000_000);
        let utxos = [first.clone(), second.clone()].concat();
        let mut classes = of_history(&first, "public:0", "own");
        classes.extend(of_history(&second, "public:1", "own"));
        let mut r = transfer(utxos, Some(300_000_000), vec![]);
        r.classes = classes;
        let parts = api::build_transfer_parts(sk, r).unwrap();
        assert!(parts.len() >= 2, "{}", parts.len());
        assert!(!spends_any(parts.iter().map(|p| &p.inputs), &first));
        assert!(parts.iter().all(|p| p.classes_mixed.is_empty()));
    }

    #[test]
    fn parts_by_history_never_refuse_what_parts_by_worth_pay() {
        // Money of the history taken first that adds next to nothing (a move-in's bundles of 20 tokens, a little ADA
        // past their least) can't pay a part's fee: the parts by history are refused, and those by what each UTxO
        // adds go.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (bundled, _) = bundles(25, 20);
        let own: Vec<UtxoResponse> = bundled
            .into_iter()
            .map(|u| UtxoResponse {
                value: (u.value.parse::<u64>().unwrap() + 50_000).to_string(),
                ..u
            })
            .collect();
        let paid_a = ada(100, 15, 10_000_000);
        let paid_b = ada(200, 15, 10_000_000);
        let utxos = [own.clone(), paid_a.clone(), paid_b.clone()].concat();
        let mut classes = of_history(&own, "public:0", "own");
        classes.extend(of_history(&paid_a, "received:aa", "received"));
        classes.extend(of_history(&paid_b, "received:bb", "received"));
        let mut r = transfer(utxos.clone(), Some(250_000_000), vec![]);
        r.classes = classes.clone();
        let parts = api::build_transfer_parts(sk, r).unwrap();
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, 250_000_000);
        let mut r = withdraw(utxos, Some(250_000_000), vec![]);
        r.classes = classes;
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        let paid: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert_eq!(paid, 250_000_000);
    }

    #[test]
    fn the_most_an_amount_can_be_is_what_its_parts_would_pay() {
        // Make public's shortfall says "up to" what `most` pays: one transaction of the largest 20 UTxOs said 500 ADA
        // could go of a balance that pays 1,100 in parts.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let mut r = withdraw(ada(1, 45, 0), None, vec![]);
        r.utxos.iter_mut().for_each(|u| u.value = "25000000".into());
        r.most = true;
        let parts = api::build_withdraw_parts(sk, r).unwrap();
        assert_eq!(parts.iter().map(|p| p.inputs.len()).sum::<usize>(), 45);
        let most: u64 = parts
            .iter()
            .map(|p| p.payments[0].lovelace.parse::<u64>().unwrap())
            .sum();
        assert!(most > 1_100_000_000, "{most}");
    }

    #[test]
    fn max_says_it_left_what_too_little_ada_pays_to_spend() {
        // 1.6.0's release review, 321-parts-worker#6 and x-scenarios-sessions#1: a little ADA and 40 of a move-in's
        // bundles at exactly their least, sent with Max to a Seedelf. The parts that can pay their fee go, and the
        // bundles after them stay: their tokens stay too, with all their ADA, and no chain carries enough ADA to them.
        // The review said each held a token that wouldn't fit, or that "a payment takes 20 at most". The last part
        // now says why they stay.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, _) = bundles(40, 20);
        utxos.extend(ada(100, 1, 2_000_000));
        let parts = api::build_transfer_parts(sk, transfer(utxos.clone(), None, vec![])).unwrap();
        let spent = sound(
            &parts
                .iter()
                .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
                .collect::<Vec<_>>(),
        );
        let last = parts.last().unwrap();
        assert!(last.left > 0, "none left, in {} parts", parts.len());
        // No chain went: what's left is every UTxO no part spends.
        assert_eq!(spent + last.left, utxos.len());
        assert_eq!(last.left_why, Some(api::LeftWhy::Fee));
        assert!(
            parts[..parts.len() - 1]
                .iter()
                .all(|p| (p.left, p.left_why) == (0, None))
        );
        // As the worker reads it (rpc.ts `LeftWhy`): on the last part alone.
        assert_eq!(serde_json::to_value(last).unwrap()["leftWhy"], "fee");
        assert!(
            parts[..parts.len() - 1]
                .iter()
                .all(|p| serde_json::to_value(p).unwrap().get("leftWhy").is_none())
        );
    }

    #[test]
    fn max_says_what_a_chains_last_part_left_holds_a_token_that_would_not_fit() {
        // 1.6.0's release review, 321-parts-worker#6: a chain went, so the ADA paid for every part, and its last part
        // left out only a UTxO whose token would total more with the rest than an output can hold: three of 2^63 − 1
        // of one token, paid into the Seedelf by a stranger. That's what the review says, not too little ADA.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let (mut utxos, _) = bundles(12, 20);
        utxos.extend(ada(100, 1, 409_000_000));
        let junk = TokenAmount {
            policy_id: "ab".repeat(28),
            asset_name: "6a756e6b".into(),
            quantity: ((1u64 << 63) - 1).to_string(),
        };
        let junk: Vec<UtxoResponse> = (200..203)
            .map(|n| utxo(n, 0, std::slice::from_ref(&junk)))
            .collect();
        utxos.extend(junk.clone());
        let parts = api::build_transfer_parts(sk, transfer(utxos.clone(), None, vec![])).unwrap();
        let built: Vec<(String, Vec<api::OutRef>)> = parts
            .iter()
            .map(|p| (p.tx_cbor.clone(), p.inputs.clone()))
            .collect();
        let carried: usize = carries(&built).iter().map(Vec::len).sum();
        assert!(carried > 0, "no chain went");
        let spent = sound(&built);
        let last = parts.last().unwrap();
        assert_eq!((last.left, last.left_why), (1, Some(api::LeftWhy::Tokens)));
        assert_eq!(serde_json::to_value(last).unwrap()["leftWhy"], "tokens");
        assert_eq!(spent + last.left, utxos.len() + carried);
        let taken: Vec<&api::OutRef> = parts.iter().flat_map(|p| &p.inputs).collect();
        assert_eq!(
            junk.iter()
                .filter(|u| !taken.iter().any(|i| i.tx_hash == u.tx_hash))
                .count(),
            1
        );
    }

    #[test]
    fn max_says_it_left_what_is_past_the_most_parts_a_payment_goes_as() {
        // 1.6.0's release review, x-scenarios-sessions#1: past 25 parts the rest stays. The review said "a payment
        // takes 20 at most", or, where parts spent fewer than 20 each, that each held a token that wouldn't fit.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let most = (api::MAX_PARTS * api::MAX_WITHDRAW_UTXOS) as u64;
        let parts =
            api::build_withdraw_parts(sk, withdraw(ada(1, most + 7, 2_000_000), None, vec![]))
                .unwrap();
        assert_eq!(parts.len(), api::MAX_PARTS);
        let last = parts.last().unwrap();
        assert_eq!((last.left, last.left_why), (7, Some(api::LeftWhy::Limit)));
        assert_eq!(serde_json::to_value(last).unwrap()["leftWhy"], "limit");
        assert!(
            parts[..parts.len() - 1]
                .iter()
                .all(|p| (p.left, p.left_why) == (0, None))
        );
    }

    #[test]
    fn max_in_parts_over_nothing_is_refused_as_one_transactions_max_is() {
        // 1.6.0's release review, 321-parts-rust#2: over no UTxOs, Max in parts came back as no parts at all, where
        // one transaction's Max says there's nothing to send, and the worker's review of the parts reads the last.
        let sk = seedelf_key_v1(PHRASE, 0).unwrap();
        let one = api::build_transfer(sk, transfer(vec![], None, vec![]))
            .err()
            .unwrap()
            .to_string();
        assert!(
            one.contains("There's nothing in the Seedelf balance to send"),
            "{one}"
        );
        let parts = api::build_transfer_parts(sk, transfer(vec![], None, vec![]));
        assert_eq!(parts.err().map(|e| e.to_string()), Some(one));
        for most in [false, true] {
            let mut r = withdraw(vec![], None, vec![]);
            r.most = most;
            let one = api::build_withdraw(sk, r.clone())
                .err()
                .unwrap()
                .to_string();
            assert!(
                one.contains("There's nothing in the Seedelf balance to withdraw"),
                "{one}"
            );
            let parts = api::build_withdraw_parts(sk, r);
            assert_eq!(parts.err().map(|e| e.to_string()), Some(one));
        }
    }
}
