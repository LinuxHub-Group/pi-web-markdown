//! The editor sees LF text. Only the verified disk snapshot determines how
//! to put the bytes back; neither the client nor the host OS selects a format.

use std::borrow::Cow;

const BOM: char = '\u{feff}';

pub(super) fn plain_text(bytes: &[u8]) -> Result<&str, &'static str> {
    // Recognize UTF-16 before the NUL heuristic. Check the whole document for
    // NUL and malformed UTF-8, not just the binary detector's sample.
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        return Err("encoding");
    }
    if super::is_probably_binary(bytes) || bytes.contains(&0) {
        return Err("binary");
    }
    std::str::from_utf8(bytes).map_err(|_| "encoding")
}

pub(super) struct Note<'a> {
    raw: &'a str,
    crlf: bool,
}

impl<'a> Note<'a> {
    pub(super) fn parse(raw: &'a str) -> Option<Self> {
        // No line breaks means LF for subsequent edits. If there's any CR,
        // every line break must be a complete CRLF pair.
        let crlf = raw.contains('\r');
        if crlf && raw.split("\r\n").any(|part| part.contains(['\r', '\n'])) {
            return None;
        }
        Some(Self { raw, crlf })
    }

    fn body(&self) -> &'a str {
        self.raw.strip_prefix(BOM).unwrap_or(self.raw)
    }

    pub(super) fn editor_text(&self) -> String {
        if self.crlf {
            self.body().replace("\r\n", "\n")
        } else {
            self.body().to_owned()
        }
    }

    pub(super) fn encode_for(&self, baseline: &Note<'_>) -> Cow<'a, str> {
        // Legacy drafts may include the disk BOM. The editor omits exactly
        // one, so compare prefixes to preserve any additional U+FEFF text
        // without prepending a second signature to a legacy draft.
        let prefix_len = |s: &str| s.len() - s.trim_start_matches(BOM).len();
        let disk_prefix = prefix_len(baseline.raw);
        let body = if disk_prefix == 0 {
            self.body()
        } else {
            self.raw
        };
        let mut text = match (self.crlf, baseline.crlf) {
            (true, false) => Cow::Owned(body.replace("\r\n", "\n")),
            (false, true) if body.contains('\n') => Cow::Owned(body.replace('\n', "\r\n")),
            _ => Cow::Borrowed(body),
        };
        if prefix_len(body) < disk_prefix {
            text.to_mut().insert(0, BOM);
        }
        text
    }
}
