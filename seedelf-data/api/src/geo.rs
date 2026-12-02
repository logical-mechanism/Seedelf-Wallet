//! The places the API isn't offered in: the countries and regions US
//! sanctions cover comprehensively (Cuba, Iran, North Korea, and Ukraine's
//! Crimea, Sevastopol, Donetsk and Luhansk). A request from an address in one
//! of them is answered 451 at the edge, before any per-address state exists
//! (`edge::limit`), and the wallet reads Cardano through Koios instead.
//!
//! The ranges are built in (`api/data/geo-blocked.txt`, from DB-IP's free
//! databases by `scripts/geo-blocked.py`, refreshed monthly), so a lookup is a
//! binary search in memory: no request leaves the server, and nothing about
//! the address is kept. Only a count of refusals per place, for the day, is
//! written to the journal once a day (`edge::keep`). A VPN or Tor exit is
//! placed where it is, not where its user is.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::OnceLock;

/// The built-in list, parsed once.
const BUNDLED: &str = include_str!("../data/geo-blocked.txt");

/// The places the list is for, by the code its ranges carry: Cuba, Iran,
/// North Korea, and Ukraine's Crimea, Sevastopol, Donetsk and Luhansk.
/// `scripts/geo-blocked.py` writes these codes.
pub const PLACES: [&str; 7] = ["CU", "IR", "KP", "UA-43", "UA-40", "UA-14", "UA-09"];

pub struct Places {
    v4: Vec<(u32, u32, &'static str)>,
    v6: Vec<(u128, u128, &'static str)>,
    /// The month of DB-IP's databases the list was made from (`YYYY-MM`).
    version: &'static str,
}

impl Places {
    /// The list the API is built with. One that doesn't parse, or isn't
    /// whole ([`Self::whole`]), stops the API at start, where it's first read:
    /// an API that started with it would refuse nobody, or not everyone it
    /// says it does, and nothing would show it. The deploy script puts the
    /// last build back by itself when a new one doesn't start.
    pub fn bundled() -> &'static Places {
        static BUILT_IN: OnceLock<Places> = OnceLock::new();
        BUILT_IN.get_or_init(|| {
            let places = Places::parse(BUNDLED).expect("api/data/geo-blocked.txt parses");
            if let Err(why) = places.whole() {
                panic!("api/data/geo-blocked.txt isn't whole: {why}");
            }
            places
        })
    }

    /// Whether the list covers each of [`PLACES`] and nothing else: `Err`
    /// names the first place with no range, or a code that isn't one of them.
    /// An empty list parses, and so does one a refresh dropped a place from.
    pub fn whole(&self) -> Result<(), String> {
        for code in PLACES {
            if self.first_of(code).is_none() {
                return Err(format!("no range for {code}"));
            }
        }
        let codes = self
            .v4
            .iter()
            .map(|(_, _, code)| *code)
            .chain(self.v6.iter().map(|(_, _, code)| *code));
        for code in codes {
            if !PLACES.contains(&code) {
                return Err(format!(
                    "a range for {code}, which isn't a place the list is for"
                ));
            }
        }
        Ok(())
    }

    /// A list in `geo-blocked.txt`'s form: `# version YYYY-MM`, then one
    /// `<start> <end> <code>` a line, sorted, IPv4 then IPv6, no two
    /// overlapping. Other `#` lines are comments.
    pub fn parse(text: &'static str) -> Result<Places, String> {
        let mut v4 = Vec::new();
        let mut v6 = Vec::new();
        let mut version = "";
        for (n, line) in text.lines().enumerate() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("# version ") {
                version = rest.trim();
                continue;
            }
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let bad = || format!("line {}: {line:?}", n + 1);
            let mut fields = line.split_whitespace();
            let (Some(start), Some(end), Some(code), None) =
                (fields.next(), fields.next(), fields.next(), fields.next())
            else {
                return Err(bad());
            };
            match (start.parse::<IpAddr>(), end.parse::<IpAddr>()) {
                (Ok(IpAddr::V4(start)), Ok(IpAddr::V4(end))) if start <= end => {
                    v4.push((u32::from(start), u32::from(end), code));
                }
                (Ok(IpAddr::V6(start)), Ok(IpAddr::V6(end))) if start <= end => {
                    v6.push((u128::from(start), u128::from(end), code));
                }
                _ => return Err(bad()),
            }
        }
        if version.is_empty() {
            return Err("no `# version` line".to_string());
        }
        ordered(&v4)?;
        ordered(&v6)?;
        Ok(Places { v4, v6, version })
    }

    /// The code of the place `ip` is in (`IR`, `UA-43`, …), if it's one the
    /// API isn't offered in. An IPv4 address written as IPv6 is read as IPv4.
    pub fn place(&self, ip: IpAddr) -> Option<&'static str> {
        match ip.to_canonical() {
            IpAddr::V4(ip) => find(&self.v4, u32::from(ip)),
            IpAddr::V6(ip) => find(&self.v6, u128::from(ip)),
        }
    }

    pub fn version(&self) -> &'static str {
        self.version
    }

    /// How many ranges: for the log line at start.
    pub fn len(&self) -> usize {
        self.v4.len() + self.v6.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// An address in the first range of `code`: for tests.
    pub fn first_of(&self, code: &str) -> Option<IpAddr> {
        self.v4
            .iter()
            .find(|(_, _, c)| *c == code)
            .map(|(start, _, _)| IpAddr::V4(Ipv4Addr::from(*start)))
            .or_else(|| {
                self.v6
                    .iter()
                    .find(|(_, _, c)| *c == code)
                    .map(|(start, _, _)| IpAddr::V6(Ipv6Addr::from(*start)))
            })
    }
}

fn ordered<T: Ord + Copy>(ranges: &[(T, T, &str)]) -> Result<(), String> {
    for pair in ranges.windows(2) {
        if pair[1].0 <= pair[0].1 {
            return Err("ranges out of order or overlapping".to_string());
        }
    }
    Ok(())
}

fn find<T: Ord + Copy>(ranges: &[(T, T, &'static str)], ip: T) -> Option<&'static str> {
    // The first range starting after `ip`; the one before it is the only one
    // that can hold it.
    let after = ranges.partition_point(|(start, _, _)| *start <= ip);
    let (_, end, code) = ranges.get(after.checked_sub(1)?)?;
    (ip <= *end).then_some(*code)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = "# a comment\n# version 2026-12\n\
        10.0.0.0 10.0.0.255 IR\n\
        10.0.2.0 10.0.2.9 UA-43\n\
        2001:db8:: 2001:db8::ffff KP\n";

    #[test]
    fn an_address_is_placed_only_inside_a_range() {
        let places = Places::parse(LIST).unwrap();
        let at = |s: &str| places.place(s.parse().unwrap());
        assert_eq!(at("10.0.0.0"), Some("IR"));
        assert_eq!(at("10.0.0.255"), Some("IR"));
        assert_eq!(at("10.0.1.0"), None);
        assert_eq!(at("10.0.2.9"), Some("UA-43"));
        assert_eq!(at("10.0.2.10"), None);
        assert_eq!(at("9.255.255.255"), None);
        assert_eq!(at("2001:db8::1"), Some("KP"));
        assert_eq!(at("2001:db8::1:0"), None);
        // An IPv4 address in IPv6's mapped form is the IPv4 address.
        assert_eq!(at("::ffff:10.0.0.7"), Some("IR"));
        assert_eq!(places.version(), "2026-12");
        assert_eq!(places.len(), 3);
    }

    #[test]
    fn a_bad_list_is_refused() {
        assert!(
            Places::parse("10.0.0.0 10.0.0.255 IR\n").is_err(),
            "no version"
        );
        assert!(Places::parse("# version 1\n10.0.0.9 10.0.0.1 IR\n").is_err());
        assert!(Places::parse("# version 1\n10.0.0.0 2001:db8:: IR\n").is_err());
        assert!(Places::parse("# version 1\n10.0.0.0 10.0.0.9\n").is_err());
        assert!(
            Places::parse("# version 1\n10.0.0.0 10.0.0.9 IR\n10.0.0.5 10.0.0.20 CU\n").is_err(),
            "overlapping"
        );
    }

    /// An empty list, and one a refresh dropped a place from, both parse: served, the first refuses nobody and the
    /// second lets a whole place through, and nothing at a deploy would show it (1.11.0's release review, geo#3).
    #[test]
    fn a_list_that_isnt_whole_is_told_apart() {
        let empty = Places::parse("# version 2026-12\n").unwrap();
        assert!(empty.is_empty());
        assert_eq!(empty.whole(), Err("no range for CU".to_string()));

        let every = "# version 2026-12\n\
            10.0.0.0 10.0.0.9 CU\n10.0.1.0 10.0.1.9 IR\n10.0.2.0 10.0.2.9 KP\n10.0.3.0 10.0.3.9 UA-43\n\
            10.0.4.0 10.0.4.9 UA-40\n10.0.5.0 10.0.5.9 UA-14\n2001:db8:: 2001:db8::ff UA-09\n";
        assert_eq!(Places::parse(every).unwrap().whole(), Ok(()));

        // Luhansk's one range gone.
        let short: &'static str = Box::leak(
            every
                .replace("2001:db8:: 2001:db8::ff UA-09\n", "")
                .into_boxed_str(),
        );
        assert_eq!(
            Places::parse(short).unwrap().whole(),
            Err("no range for UA-09".to_string())
        );

        // A code that isn't a place the list is for: a typo, or a place added to the script alone.
        let other: &'static str =
            Box::leak(format!("{every}2001:db9:: 2001:db9::ff SY\n").into_boxed_str());
        assert!(
            Places::parse(other)
                .unwrap()
                .whole()
                .unwrap_err()
                .contains("SY")
        );
    }

    #[test]
    fn the_bundled_list_covers_each_place_and_nothing_else_seen_here() {
        let places = Places::bundled();
        assert!(places.version().len() == 7, "a YYYY-MM version");
        assert_eq!(places.whole(), Ok(()));
        for code in PLACES {
            let ip = places
                .first_of(code)
                .unwrap_or_else(|| panic!("no range for {code}"));
            assert_eq!(places.place(ip), Some(code));
        }
        // Addresses that aren't in any of them.
        for ip in [
            "8.8.8.8",
            "1.1.1.1",
            "127.0.0.1",
            "10.0.0.1",
            "192.168.1.1",
            "::1",
            "2606:4700:4700::1111",
        ] {
            assert_eq!(places.place(ip.parse().unwrap()), None, "{ip}");
        }
    }
}
