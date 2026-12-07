#!/usr/bin/env python3
"""The fuzz targets' fixtures and seed corpora, from the crates' own vector files.

Usage: seeds.py <the repository's root> <a folder for the corpora> <where to write fixtures.rs>

Every key in the fixtures is a test key the vector files already publish. The seeds are the vectors' own bytes, good
and refused, each laid out as its target reads its input (see each file under */fuzz_targets/)."""
import hashlib
import json
import os
import sys

root, corpora, fixtures = sys.argv[1], sys.argv[2], sys.argv[3]
VECTORS = os.path.join(root, "seedelf-platform/seedelf-messaging/tests/vectors")


def load(name):
    with open(os.path.join(VECTORS, name)) as f:
        return json.load(f)


session, reveal = load("messaging_session_v1.json"), load("messaging_reveal_v1.json")
certificate, relay, v1 = load("messaging_certificate_v1.json"), load("messaging_relay_v1.json"), load("messaging_v1.json")

OVERHEAD = 145  # an envelope's bytes beyond its plaintext's


def seed(target, data):
    """One seed, named by its hash so a second run writes nothing new."""
    folder = os.path.join(corpora, target)
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, hashlib.sha256(data).hexdigest()[:20]), "wb") as f:
        f.write(data)


def padded(inner, size):
    """inner | 0x80 | zeros, to an envelope's plaintext (protocol.md §16.1)."""
    return inner + b"\x80" + bytes(size - OVERHEAD - len(inner) - 1)


def sends(one):
    return [event["send"] for event in one["events"] if "send" in event]


# ---- fixtures.rs ----------------------------------------------------------------------------------------------------
readers = [one for one in session["sessions"] if one["seedelf"] is not None]
first = reveal["conversations"][0]
lines = [
    "// Written by fuzz/seeds.py from the crates' vector files: every key is one those files publish.",
    "",
    "pub struct SessionReader {",
    "    pub key: &'static str,",
    "    pub network: u8,",
    "    pub policy: &'static str,",
    "    pub name: &'static str,",
    "    pub generator: &'static str,",
    "    pub public_value: &'static str,",
    "    pub t: u64,",
    "}",
    "",
    "pub const SESSION_READERS: &[SessionReader] = &[",
]
for one in readers:
    s = one["seedelf"]
    lines += [
        "    SessionReader {",
        f'        key: "{one["responder_secret_key"]}",',
        f'        network: {s["network"]},',
        f'        policy: "{s["policy"]}",',
        f'        name: "{s["name"]}",',
        f'        generator: "{s["generator"]}",',
        f'        public_value: "{s["public_value"]}",',
        f'        t: {one["t"]},',
        "    },",
    ]
lines += [
    "];",
    "",
    f'pub const REVEAL_NETWORK: u8 = {reveal["chain"]["network"]};',
    f'pub const REVEAL_POLICY: &str = "{reveal["chain"]["policy"]}";',
    f'pub const REVEAL_INITIATOR_KEY: &str = "{first["initiator_secret_key"]}";',
    f'pub const REVEAL_RESPONDER_KEY: &str = "{first["responder_secret_key"]}";',
    f'pub const REVEAL_INITIATOR_STATE: &str = "{first["initiator_state"]}";',
    f'pub const REVEAL_RESPONDER_STATE: &str = "{first["responder_state"]}";',
    f'pub const CERTIFICATE_POLICY: &str = "{certificate["certificates"][0]["policy"]}";',
    "",
    "// For the start-up check that this build's arithmetic is right: a good certificate and its network, a good",
    "// reveal of the answered conversation, and a key with its root register.",
    f'pub const GOOD_CERTIFICATE: &str = "{certificate["certificates"][0]["certificate"]}";',
    f'pub const GOOD_CERTIFICATE_NETWORK: u8 = {certificate["certificates"][0]["network"]};',
    f'pub const GOOD_REVEAL: &str = "{reveal["reveals"][0]["reveal"]}";',
    f'pub const OWNER_KEY: &str = "{v1["vectors"][0]["secret_key"]}";',
    f'pub const OWNED_GENERATOR: &str = "{v1["vectors"][0]["root_register"]["generator"]}";',
    f'pub const OWNED_PUBLIC_VALUE: &str = "{v1["vectors"][0]["root_register"]["public_value"]}";',
    "",
]
os.makedirs(os.path.dirname(fixtures), exist_ok=True)
with open(fixtures, "w") as f:
    f.write("\n".join(lines))
# The same, for replay.mjs: the first reader's key, the answered conversation's state at the side written to, and a
# Seedelf key for the scan's question (the envelope file's first test key).
with open(os.path.join(os.path.dirname(corpora.rstrip("/")), "fixtures.json"), "w") as f:
    json.dump(
        {
            "readers": [{"key": one["responder_secret_key"]} for one in readers],
            "responderState": first["responder_state"],
            "seedelfKey": v1["vectors"][0]["secret_key"],
        },
        f,
    )

# ---- the corpora ----------------------------------------------------------------------------------------------------
# Envelopes: every one the files hold, kept and refused. The relay's two envelope targets read the same bytes.
envelopes = [bytes.fromhex(s["envelope"]) for one in session["sessions"] for s in sends(one)]
envelopes += [bytes.fromhex(case["envelope"]) for case in v1["vectors"]]
envelopes += [bytes.fromhex(post["envelope"]) for post in relay["posts"]]
for data in envelopes:
    seed("envelope", data)
    seed("relay_envelope", data)

# First messages: [reader][clock] then the padded inner message, as its reader's key opens it.
for index, one in enumerate(readers):
    for s in sends(one):
        if s["kind"] == "first-contact":
            seed("first", bytes([index, 0]) + padded(bytes.fromhex(s["inner"]), s["envelope_size"]))
# And one with nothing in it, and one that's only padding.
seed("first", bytes([0, 0]))
seed("first", bytes([0, 0]) + padded(b"", 512))

# Session messages for the answered conversation: [side] then a padded 0x02 inner message under its cid. None in the
# files is that conversation's, so each is another's with the cid changed: it reaches the ratchet and fails there.
cid = bytes.fromhex(first["cid"])
for one in session["sessions"]:
    for s in sends(one):
        inner = bytes.fromhex(s["inner"])
        if s["kind"] == "session":
            for side in (0, 1):
                seed("session", bytes([side]) + padded(b"\x02" + cid + inner[17:], s["envelope_size"]))
        else:
            seed("session", bytes([0]) + padded(inner, s["envelope_size"]))

# Stored records: the reveal file's four states, and the two empty lists.
for conversation in reveal["conversations"]:
    seed("records", bytes.fromhex(conversation["initiator_state"]))
    seed("records", bytes.fromhex(conversation["responder_state"]))
seed("records", bytes([2]) + bytes(8) + bytes(2))  # no requests
seed("records", bytes([1]) + bytes(4))  # no tombstones

# Certificates: the four good ones and every refusal.
certificates = [bytes.fromhex(c["certificate"]) for c in certificate["certificates"]]
certificates += [bytes.fromhex(c["certificate"]) for c in certificate["refusals"]]
for data in certificates:
    seed("certificate", data)
    seed("relay_certificate", data)

# Withdrawals: [chains] then the withdrawal, then the certificate it's checked against. Bit 0 of the first byte is the
# network the withdrawal is read under, bit 1 the certificate's.
for w in certificate["withdrawals"]:
    held = certificate["certificates"][w["certificate"]]
    which = w["network"] | (held["network"] << 1)
    data = bytes([which]) + bytes.fromhex(w["withdrawal"]) + bytes.fromhex(held["certificate"])
    seed("withdrawal", data)
    seed("relay_withdrawal", data)
for w in certificate["withdrawal_refusals"]:
    which = w["network"] | (w["against"]["network"] << 1)
    data = bytes([which]) + bytes.fromhex(w["withdrawal"]) + bytes.fromhex(w["against"]["certificate"])
    seed("withdrawal", data)
    seed("relay_withdrawal", data)

# Reveals: the three good ones and every check's bytes.
for r in reveal["reveals"]:
    seed("reveal", bytes.fromhex(r["reveal"]))
for check in reveal["checks"]:
    seed("reveal", bytes.fromhex(check["reveal"]))

# Registers, as the funds scan reads a datum: [0] then g and u. The files' registers, and each bad point the relay
# file holds, in either place beside a good one.
G = bytes.fromhex(v1["vectors"][0]["root_register"]["generator"])
registers = []
for case in v1["vectors"]:
    for name in ("root_register", "rerandomized_register"):
        registers.append(bytes.fromhex(case[name]["generator"]) + bytes.fromhex(case[name]["public_value"]))
for one in readers:
    registers.append(bytes.fromhex(one["seedelf"]["generator"]) + bytes.fromhex(one["seedelf"]["public_value"]))
for post in relay["posts"]:
    if post["error"] in ("invalid_encoding", "not_in_subgroup", "identity_point"):
        envelope = bytes.fromhex(post["envelope"])
        for point in (envelope[1:49], envelope[81:129]):
            registers.append(point + G)
            registers.append(G + point)
for data in registers:
    seed("register", bytes([0]) + data)
seed("register", bytes([0x80]) + b"not hex" + b"at all")
seed("register", bytes([0]))

# The relay's own files: nothing of them is in the vectors, so its decoders start from their first bytes alone.
for first_byte in range(4):
    seed("relay_files", bytes([first_byte]) + bytes(16))

for target in sorted(os.listdir(corpora)):
    print(f"{target}: {len(os.listdir(os.path.join(corpora, target)))} seeds")
