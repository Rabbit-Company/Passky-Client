use super::protocol;

pub fn mapping_name(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() > 256 {
        return None;
    }
    let end = bytes.iter().position(|byte| *byte == 0)?;
    (end > 0).then(|| &bytes[..=end])
}

pub fn answer_in_place(shared: &mut [u8], handle: impl FnOnce(&[u8]) -> Vec<u8>) -> bool {
    let limit = shared.len().min(protocol::MAX_MESSAGE + 4);
    let Some((head, _)) = shared.split_first_chunk::<4>() else {
        return false;
    };
    let length = u32::from_be_bytes(*head) as usize;
    if length == 0 || 4 + length > limit {
        return false;
    }

    let mut reply = protocol::frame(&handle(&shared[4..4 + length]));
    if reply.len() > limit {
        reply = protocol::frame(&protocol::failure());
    }
    shared[..reply.len()].copy_from_slice(&reply);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh_agent::protocol::{FAILURE, REQUEST_IDENTITIES};

    #[test]
    fn reads_the_mapping_name_up_to_its_end() {
        assert_eq!(
            mapping_name(b"PageantRequest1a2b\0"),
            Some(&b"PageantRequest1a2b\0"[..])
        );
        assert_eq!(mapping_name(b"name\0rest"), Some(&b"name\0"[..]));
        assert_eq!(mapping_name(b"no end"), None);
        assert_eq!(mapping_name(b"\0"), None);
        assert_eq!(mapping_name(&[b'a'; 300]), None);
    }

    #[test]
    fn answers_in_the_shared_memory() {
        let mut shared = vec![0u8; 8192];
        shared[..5].copy_from_slice(&[0, 0, 0, 1, REQUEST_IDENTITIES]);

        let mut seen = Vec::new();
        assert!(answer_in_place(&mut shared, |request| {
            seen = request.to_vec();
            vec![FAILURE]
        }));
        assert_eq!(seen, vec![REQUEST_IDENTITIES]);
        assert_eq!(&shared[..5], &[0, 0, 0, 1, FAILURE]);
    }

    #[test]
    fn refuses_lengths_outside_the_shared_memory() {
        let mut shared = vec![0u8; 16];
        shared[..4].copy_from_slice(&20u32.to_be_bytes());
        assert!(!answer_in_place(&mut shared, |_| panic!(
            "must not be called"
        )));

        let mut empty = vec![0u8; 16];
        assert!(!answer_in_place(&mut empty, |_| panic!(
            "must not be called"
        )));
        assert!(!answer_in_place(&mut [0u8; 3], |_| panic!(
            "must not be called"
        )));
    }

    #[test]
    fn replaces_an_answer_that_does_not_fit_with_a_failure() {
        let mut shared = vec![0u8; 16];
        shared[..5].copy_from_slice(&[0, 0, 0, 1, REQUEST_IDENTITIES]);

        assert!(answer_in_place(&mut shared, |_| vec![7u8; 64]));
        assert_eq!(&shared[..5], &[0, 0, 0, 1, FAILURE]);
    }
}
