pub const FAILURE: u8 = 5;
pub const REQUEST_IDENTITIES: u8 = 11;
pub const IDENTITIES_ANSWER: u8 = 12;
pub const SIGN_REQUEST: u8 = 13;
pub const SIGN_RESPONSE: u8 = 14;

pub const RSA_SHA2_256: u32 = 2;
pub const RSA_SHA2_512: u32 = 4;

pub const MAX_MESSAGE: usize = 256 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum Request {
    Identities,
    Sign {
        key: Vec<u8>,
        data: Vec<u8>,
        flags: u32,
    },
    Unsupported(u8),
}

struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn uint32(&mut self) -> Option<u32> {
        let (head, rest) = self.bytes.split_first_chunk::<4>()?;
        self.bytes = rest;
        Some(u32::from_be_bytes(*head))
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        let length = self.uint32()? as usize;
        if length > self.bytes.len() {
            return None;
        }
        let (value, rest) = self.bytes.split_at(length);
        self.bytes = rest;
        Some(value)
    }
}

pub fn parse(message: &[u8]) -> Option<Request> {
    let (&kind, body) = message.split_first()?;
    let mut reader = Reader { bytes: body };

    match kind {
        REQUEST_IDENTITIES => Some(Request::Identities),
        SIGN_REQUEST => {
            let key = reader.string()?.to_vec();
            let data = reader.string()?.to_vec();
            let flags = reader.uint32().unwrap_or(0);
            Some(Request::Sign { key, data, flags })
        }
        other => Some(Request::Unsupported(other)),
    }
}

fn put_string(out: &mut Vec<u8>, value: &[u8]) {
    out.extend_from_slice(&(value.len() as u32).to_be_bytes());
    out.extend_from_slice(value);
}

pub fn identities(keys: &[(Vec<u8>, String)]) -> Vec<u8> {
    let mut out = vec![IDENTITIES_ANSWER];
    out.extend_from_slice(&(keys.len() as u32).to_be_bytes());
    for (blob, comment) in keys {
        put_string(&mut out, blob);
        put_string(&mut out, comment.as_bytes());
    }
    out
}

pub fn signature(blob: &[u8]) -> Vec<u8> {
    let mut out = vec![SIGN_RESPONSE];
    put_string(&mut out, blob);
    out
}

pub fn failure() -> Vec<u8> {
    vec![FAILURE]
}

pub fn frame(message: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(message.len() + 4);
    put_string(&mut out, message);
    out
}

pub fn read_frame(stream: &mut impl std::io::Read) -> std::io::Result<Option<Vec<u8>>> {
    let mut length = [0u8; 4];
    match stream.read_exact(&mut length) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }

    let length = u32::from_be_bytes(length) as usize;
    if length == 0 || length > MAX_MESSAGE {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "message size",
        ));
    }

    let mut message = vec![0u8; length];
    stream.read_exact(&mut message)?;
    Ok(Some(message))
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXTENSION: u8 = 27;

    #[test]
    fn reads_identity_and_sign_requests() {
        assert_eq!(parse(&[REQUEST_IDENTITIES]), Some(Request::Identities));

        let mut message = vec![SIGN_REQUEST];
        put_string(&mut message, b"key");
        put_string(&mut message, b"data");
        message.extend_from_slice(&RSA_SHA2_256.to_be_bytes());
        assert_eq!(
            parse(&message),
            Some(Request::Sign {
                key: b"key".to_vec(),
                data: b"data".to_vec(),
                flags: RSA_SHA2_256
            })
        );

        assert_eq!(
            parse(&[EXTENSION, 0, 0]),
            Some(Request::Unsupported(EXTENSION))
        );
        assert_eq!(parse(&[]), None);
    }

    #[test]
    fn refuses_truncated_sign_requests() {
        assert_eq!(parse(&[SIGN_REQUEST, 0, 0, 0, 9, 1, 2]), None);
        assert_eq!(parse(&[SIGN_REQUEST, 0, 0]), None);
    }

    #[test]
    fn writes_answers_in_the_agent_format() {
        assert_eq!(identities(&[]), vec![IDENTITIES_ANSWER, 0, 0, 0, 0]);
        assert_eq!(
            identities(&[(vec![1, 2], "a".into())]),
            vec![
                IDENTITIES_ANSWER,
                0,
                0,
                0,
                1,
                0,
                0,
                0,
                2,
                1,
                2,
                0,
                0,
                0,
                1,
                b'a'
            ]
        );
        assert_eq!(signature(&[9]), vec![SIGN_RESPONSE, 0, 0, 0, 1, 9]);
        assert_eq!(frame(&[FAILURE]), vec![0, 0, 0, 1, FAILURE]);
    }

    #[test]
    fn frames_are_limited_in_size() {
        let mut huge: &[u8] = &[0x10, 0, 0, 0];
        assert!(read_frame(&mut huge).is_err());

        let mut empty: &[u8] = &[];
        assert!(read_frame(&mut empty).unwrap().is_none());

        let mut one: &[u8] = &[0, 0, 0, 1, REQUEST_IDENTITIES];
        assert_eq!(
            read_frame(&mut one).unwrap(),
            Some(vec![REQUEST_IDENTITIES])
        );
    }
}
