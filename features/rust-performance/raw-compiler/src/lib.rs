use std::cell::RefCell;

const MAX_INPUT_BYTES: usize = 24 * 1024 * 1024;
const RECORD_PREFIX: &[u8] = b"[0,268435456,\"";
const RECORD_SUFFIX: &[u8] = b"\"]\n";

#[derive(Default)]
struct Batch {
    input: Vec<u8>,
    positions: Vec<u32>,
    records: Vec<u8>,
}

thread_local! {
    static BATCH: RefCell<Batch> = RefCell::new(Batch::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve(size: usize) -> *mut u8 {
    if size > MAX_INPUT_BYTES {
        return std::ptr::null_mut();
    }

    BATCH.with_borrow_mut(|batch| {
        if size > batch.input.len() {
            batch.input.resize(size, 0);
        }
        batch.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn compile(size: usize) -> usize {
    BATCH.with_borrow_mut(|batch| {
        let Batch {
            input,
            positions,
            records,
        } = batch;

        positions.clear();
        records.clear();
        let Some(input) = input.get(..size) else {
            return 0;
        };

        let mut offset = 0;
        let mut lines = input.split(|&byte| byte == b'\n').peekable();
        while let Some(line) = lines.next() {
            let has_line_feed = lines.peek().is_some();
            if !has_line_feed && line.contains(&b'\r') {
                // LineIterator switches to CR separators after the final LF.
                break;
            }
            let next = offset + utf16_len(line) + 1;
            if let Some(hostname) = canonical_hostname(line) {
                positions.extend([offset as u32, next as u32]);
                records.extend_from_slice(RECORD_PREFIX);
                records.extend_from_slice(hostname);
                records.extend_from_slice(RECORD_SUFFIX);
            }
            offset = next;
        }

        positions.len() / 2
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn positions() -> *const u32 {
    BATCH.with_borrow(|batch| batch.positions.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn records() -> *const u8 {
    BATCH.with_borrow(|batch| batch.records.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn records_size() -> usize {
    BATCH.with_borrow(|batch| batch.records.len())
}

fn utf16_len(bytes: &[u8]) -> usize {
    if bytes.is_ascii() {
        return bytes.len();
    }
    // TextEncoder emits valid UTF-8. Count leading bytes, plus the second
    // UTF-16 code unit represented by each four-byte character.
    bytes
        .iter()
        .map(|&byte| usize::from(byte & 0xc0 != 0x80) + usize::from(byte >= 0xf0))
        .sum()
}

fn canonical_hostname(line: &[u8]) -> Option<&[u8]> {
    let hostname = if let Some(anchored) = line.strip_prefix(b"||") {
        anchored.strip_suffix(b"^")?
    } else {
        line.strip_prefix(b"0.0.0.0 ")
            .or_else(|| line.strip_prefix(b"127.0.0.1 "))
            .unwrap_or(line)
    };
    if hostname.len() > 253 || !hostname.last()?.is_ascii_lowercase() {
        return None;
    }

    let mut labels = hostname.split(|&byte| byte == b'.');
    let first = labels.next()?;
    let final_label = labels.next_back()?;
    if final_label.len() < 2
        || !valid_label(first)
        || !valid_label(final_label)
        || !labels.all(valid_label)
    {
        return None;
    }
    Some(hostname)
}

fn valid_label(label: &[u8]) -> bool {
    fn is_alnum(byte: u8) -> bool {
        byte.is_ascii_lowercase() || byte.is_ascii_digit()
    }

    !label.is_empty()
        && label.len() <= 63
        && is_alnum(label[0])
        && is_alnum(label[label.len() - 1])
        && label.iter().all(|&byte| is_alnum(byte) || byte == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_forms_have_no_indentation_or_options() {
        for line in [
            "ads.test",
            "||a-b.ads.test^",
            "0.0.0.0 ads.test",
            "127.0.0.1 ads.test",
        ] {
            assert!(canonical_hostname(line.as_bytes()).is_some(), "{line}");
        }
        for line in [
            " ads.test",
            "\tads.test",
            "ads.test ",
            "ads.t",
            "ads.123",
            "ads-.test",
            "ads..test",
            "ADS.test",
            "||ads.test",
            "||ads.test^$third-party",
            "@@||ads.test^",
            "ads.test##.banner",
            "0.0.0.0  ads.test",
            "ads.test\\",
        ] {
            assert!(canonical_hostname(line.as_bytes()).is_none(), "{line}");
        }
    }

    #[test]
    fn offset_uses_javascript_code_units() {
        let text = "! tést 🦀\n||ads.test^\n! last\rads.test";
        let start = "! tést 🦀\n".encode_utf16().count() as u32;
        let end = start + "||ads.test^\n".len() as u32;
        assert_eq!(utf16_len(text.as_bytes()), text.encode_utf16().count());
        reserve(text.len());
        BATCH.with_borrow_mut(|batch| batch.input[..text.len()].copy_from_slice(text.as_bytes()));
        assert_eq!(compile(text.len()), 1);
        BATCH.with_borrow(|batch| {
            assert_eq!(batch.positions, [start, end]);
            assert_eq!(batch.records, b"[0,268435456,\"ads.test\"]\n");
        });
    }
}
