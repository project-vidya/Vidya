use crate::error::{Res, internal};
use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Key},
};
use argon2::{
    Algorithm, Argon2, Params, Version,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use rand::Rng;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;
use tokio::sync::{Semaphore, SemaphorePermit};
use totp_rs::{Builder, Secret, Totp};

/// Checked when the ID does not exist, so that a wrong ID takes as long as a wrong password.
static NOBODY: LazyLock<String> = LazyLock::new(|| hash_now("nobody"));

fn hash_now(password: &str) -> String {
    hash_with(&Argon2::default(), password)
}

fn hash_with(argon: &Argon2, password: &str) -> String {
    argon
        .hash_password(password.as_bytes())
        .expect("argon2 with its settings")
        .to_string()
}

/// A login's first password.
#[derive(Clone)]
pub struct FirstPassword {
    pub text: String,
    random: bool,
}

impl FirstPassword {
    /// Can be read out or copied from paper: no 0 O 1 l I.
    pub fn random() -> Self {
        const LETTERS: &[u8] = b"abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679";
        let mut rng = rand::rng();
        let text = (0..8)
            .map(|_| LETTERS[rng.random_range(0..LETTERS.len())] as char)
            .collect();
        Self { text, random: true }
    }

    pub fn typed(text: String) -> Self {
        Self {
            text,
            random: false,
        }
    }

    /// Nobody can guess a random one, and it is replaced at the first login, so a light hash is enough.
    /// The full one would take minutes for a whole school on a small server.
    fn hash(&self) -> String {
        if !self.random {
            return hash_now(&self.text);
        }
        let light = Params::new(LIGHT_KIB, 1, 1, None).expect("valid settings");
        let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, light);
        hash_with(&argon, &self.text)
    }
}
const LIGHT_KIB: u32 = 4096;

/// How many passwords are hashed at once.
pub fn turns() -> usize {
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
    (cores * 2).clamp(4, 16)
}

/// The right to hash or check one password.
pub type Turn = SemaphorePermit<'static>;

/// A full hash takes 19 MiB and a core for a moment, so a burst of logins waits here in line.
pub async fn turn() -> Res<Turn> {
    static TURNS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(turns()));
    TURNS.acquire().await.map_err(internal)
}

pub async fn hash(password: String) -> Res<String> {
    let turn = turn().await?;
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        hash_now(&password)
    })
    .await
    .map_err(internal)
}

/// One password per entry, on every core: a whole school is a few thousand of them.
/// Takes no turn: the cores bound it, and it runs inside the transaction of an import.
pub async fn hash_all(passwords: Vec<FirstPassword>) -> Res<Vec<String>> {
    tokio::task::spawn_blocking(move || {
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get());
        let size = passwords.len().div_ceil(threads).max(1);
        std::thread::scope(|s| {
            let work: Vec<_> = passwords
                .chunks(size)
                .map(|part| s.spawn(|| part.iter().map(FirstPassword::hash).collect::<Vec<_>>()))
                .collect();
            work.into_iter()
                .flat_map(|w| w.join().expect("hashing does not panic"))
                .collect()
        })
    })
    .await
    .map_err(internal)
}

/// The turn goes into the thread and comes back out: a caller who hangs up does not stop the
/// hashing, so the place stays taken until it ends.
pub async fn verify(turn: Turn, password: String, hash: Option<String>) -> Res<(bool, Turn)> {
    tokio::task::spawn_blocking(move || {
        let known = hash.is_some();
        let hash = hash.as_deref().unwrap_or(&NOBODY);
        let is = |hash: &str| {
            PasswordHash::new(hash).is_ok_and(|h| {
                Argon2::default()
                    .verify_password(password.as_bytes(), &h)
                    .is_ok()
            })
        };
        if hash.contains(&format!("$m={LIGHT_KIB},")) {
            is(&NOBODY); // as slow as every other login, so the time tells nothing
        }
        (is(hash) && known, turn)
    })
    .await
    .map_err(internal)
}

pub fn random_token() -> String {
    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256(s: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(s))
}

/// Like `sha256`, but nobody can work it out without the key. `text` begins with what it is for.
pub fn keyed_hash(key: &[u8; 32], text: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("any key length is fine");
    mac.update(text.as_bytes());
    hex(&mac.finalize().into_bytes())
}

pub fn encrypt(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
    let nonce: [u8; 12] = rand::random();
    let mut out = nonce.to_vec();
    let body = Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key))
        .encrypt(&Nonce::from(nonce), plain)
        .expect("short text always encrypts");
    out.extend(body);
    out
}

pub fn decrypt(key: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
    let (nonce, body) = sealed.split_first_chunk::<12>()?;
    Aes256Gcm::new(&Key::<Aes256Gcm>::from(*key))
        .decrypt(&Nonce::from(*nonce), body)
        .ok()
}

pub fn new_totp_secret() -> Vec<u8> {
    Secret::generate().as_bytes().to_vec()
}

pub fn totp(secret: Vec<u8>, account: &str, issuer: &str) -> Res<Totp> {
    Builder::new()
        .with_secret(secret)
        .with_account_name(account.replace(':', " "))
        .with_issuer(Some(issuer.replace(':', " ")))
        .build()
        .map_err(internal)
}

/// The time step of a correct code that was not used before.
pub fn check_code(totp: &Totp, code: &str, last_step: Option<u64>) -> Option<u64> {
    let step = totp.check_current(code)?;
    last_step.is_none_or(|l| step > l).then_some(step)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_text_opens_only_with_its_key() {
        let sealed = encrypt(&[1; 32], b"secret");
        assert_eq!(decrypt(&[1; 32], &sealed).unwrap(), b"secret");
        assert!(decrypt(&[2; 32], &sealed).is_none());
        assert!(decrypt(&[1; 32], b"short").is_none());
    }

    #[tokio::test]
    async fn first_passwords_open_the_login_and_typed_ones_get_the_full_hash() {
        let two = vec![
            FirstPassword::random(),
            FirstPassword::typed("14082012".into()),
        ];
        let hashes = hash_all(two.clone()).await.ok().unwrap();
        assert!(hashes[0].contains("$m=4096,") && hashes[1].contains("$m=19456,t=2,"));
        let right = async |password: &str, hash: Option<String>| {
            let turn = turn().await.ok().unwrap();
            verify(turn, password.into(), hash).await.ok().unwrap().0
        };
        for (p, h) in two.into_iter().zip(hashes) {
            assert!(right(&p.text, Some(h.clone())).await);
            assert!(!right("nobody", Some(h)).await);
        }
        assert!(!right("nobody", None).await);
    }

    #[test]
    fn the_keyed_hash_is_hmac_sha256() {
        // Worked out with OpenSSL
        let hash = keyed_hash(&[0x0b; 32], "Hi There");
        assert_eq!(
            hash,
            "198a607eb44bfbc69903a0f1cf2bbdc5ba0aa3f3d9ae3c1c7a3b1696a0b68cf7"
        );
        assert_ne!(hash, keyed_hash(&[0x0c; 32], "Hi There"));
    }

    #[test]
    fn a_code_works_once() {
        let t = totp(vec![7; 20], "a@b.in", "ABC: School").unwrap();
        let code = t.generate_current().to_string();
        let step = check_code(&t, &code, None).unwrap();
        assert!(check_code(&t, &code, Some(step)).is_none());
        assert!(check_code(&t, "000", None).is_none());
    }
}
