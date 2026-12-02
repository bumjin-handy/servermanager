//! Encrypted credential vault.
//!
//! Secrets are AES-256-GCM encrypted and stored in `credentials.enc` inside the
//! app data directory. The AES key itself never touches disk in plaintext: it is
//! protected by the OS (Windows DPAPI), so a leaked `credentials.enc` file cannot
//! be decrypted without the original Windows user account.
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use anyhow::{bail, Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

const FILE_NAME: &str = "credentials.enc";
const KEY_FILE_NAME: &str = "vault.key";
const VAULT_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncEntry {
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultFile {
    v: u32,
    entries: HashMap<String, EncEntry>,
}

pub struct CredentialVault {
    path: PathBuf,
    key: [u8; 32],
}

impl CredentialVault {
    pub fn load(app_data_dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&app_data_dir).context("create app data dir")?;
        let key_path = app_data_dir.join(KEY_FILE_NAME);
        let key_bytes = if key_path.exists() {
            let blob = fs::read(&key_path).context("read vault.key")?;
            dpapi_unprotect(&blob).context("복호화 키를 풀 수 없습니다")?
        } else {
            let mut key = [0u8; 32];
            rand::fill(&mut key);
            let blob = dpapi_protect(&key)?;
            fs::write(&key_path, blob).context("write vault.key")?;
            key.to_vec()
        };
        if key_bytes.len() != 32 {
            bail!("vault.key 형식 오류");
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&key_bytes);
        Ok(Self {
            path: app_data_dir.join(FILE_NAME),
            key,
        })
    }

    pub fn save(&mut self, server_id: &str, secret: &str) -> Result<()> {
        if secret.trim().is_empty() {
            bail!("암호(또는 개인키)가 비어 있습니다");
        }
        let mut vault = self.read_file();
        let nonce_bytes = random_nonce();
        let ciphertext = encrypt_with(&self.key, &nonce_bytes, secret.as_bytes())?;
        vault.entries.insert(
            server_id.to_string(),
            EncEntry {
                nonce: B64.encode(nonce_bytes),
                ciphertext: B64.encode(ciphertext),
            },
        );
        self.write_file(&vault)
    }

    pub fn load_secret(&self, server_id: &str) -> Result<Option<String>> {
        let vault = self.read_file();
        let Some(entry) = vault.entries.get(server_id) else {
            return Ok(None);
        };
        let nonce_bytes = B64
            .decode(&entry.nonce)
            .context("nonce 디코딩 실패")?;
        let ciphertext = B64
            .decode(&entry.ciphertext)
            .context("ciphertext 디코딩 실패")?;
        let plain = decrypt_with(&self.key, &nonce_bytes, &ciphertext)?;
        Ok(Some(String::from_utf8(plain).context("복호화 결과 인코딩 오류")?))
    }

    pub fn delete(&mut self, server_id: &str) -> Result<()> {
        let mut vault = self.read_file();
        if vault.entries.remove(server_id).is_some() {
            self.write_file(&vault)?;
        }
        Ok(())
    }

    fn read_file(&self) -> VaultFile {
        match fs::read_to_string(&self.path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|_| VaultFile {
                v: VAULT_VERSION,
                entries: HashMap::new(),
            }),
            Err(_) => VaultFile {
                v: VAULT_VERSION,
                entries: HashMap::new(),
            },
        }
    }

    fn write_file(&self, vault: &VaultFile) -> Result<()> {
        let raw = serde_json::to_string_pretty(vault).context("직렬화 실패")?;
        fs::write(&self.path, raw).context("credentials.enc 저장 실패")?;
        Ok(())
    }
}

fn encrypt_with(key: &[u8; 32], nonce: &[u8; 12], plain: &[u8]) -> Result<Vec<u8>> {
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|_| anyhow::anyhow!("AES 키 초기화 실패"))?;
    cipher
        .encrypt(&Nonce::from(*nonce), plain)
        .map_err(|_| anyhow::anyhow!("암호화 실패"))
}

fn decrypt_with(key: &[u8; 32], nonce: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>> {
    let nonce = Nonce::try_from(nonce).map_err(|_| anyhow::anyhow!("nonce 길이 오류"))?;
    let cipher =
        Aes256Gcm::new_from_slice(key).map_err(|_| anyhow::anyhow!("AES 키 초기화 실패"))?;
    cipher
        .decrypt(&nonce, ciphertext)
        .map_err(|_| anyhow::anyhow!("복호화 실패"))
}

fn random_nonce() -> [u8; 12] {
    let mut nonce = [0u8; 12];
    rand::fill(&mut nonce);
    nonce
}

#[cfg(windows)]
fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let ok = unsafe {
        CryptProtectData(
            &mut input,
            windows::core::PWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if let Err(e) = ok {
        return Err(anyhow::anyhow!("CryptProtectData 실패: {e}"));
    }
    let out = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _))); }
    Ok(out)
}

#[cfg(windows)]
fn dpapi_unprotect(blob: &[u8]) -> Result<Vec<u8>> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let ok = unsafe {
        CryptUnprotectData(
            &mut input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if let Err(e) = ok {
        return Err(anyhow::anyhow!("CryptUnprotectData 실패: {e}"));
    }
    let out = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _))); }
    Ok(out)
}

#[cfg(not(windows))]
fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>> {
    // Non-Windows fallback: no OS protection (development convenience only).
    Ok(data.to_vec())
}

#[cfg(not(windows))]
fn dpapi_unprotect(blob: &[u8]) -> Result<Vec<u8>> {
    Ok(blob.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sm-vault-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const FIXTURE_KEY: [u8; 32] = [
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
        25, 26, 27, 28, 29, 30, 31,
    ];
    const FIXTURE_NONCE: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const FIXTURE_PLAIN: &str = "p@ssw0rd!-테스트";

    // Produced with aes-gcm 0.10 / rand 0.8 before the major upgrade; must keep decrypting.
    const FIXTURE_CT_B64: &str = "daopppukguJtj47CnP9gjK/JWSPYMRarP3ymaLY9591mrns=";

    #[test]
    fn fixture_ciphertext_decrypts() {
        let ct = B64.decode(FIXTURE_CT_B64).unwrap();
        let plain = decrypt_with(&FIXTURE_KEY, &FIXTURE_NONCE, &ct).unwrap();
        assert_eq!(String::from_utf8(plain).unwrap(), FIXTURE_PLAIN);
    }

    #[test]
    fn encrypt_is_deterministic_for_fixture_and_roundtrips() {
        let ct = encrypt_with(&FIXTURE_KEY, &FIXTURE_NONCE, FIXTURE_PLAIN.as_bytes()).unwrap();
        assert_eq!(B64.encode(&ct), FIXTURE_CT_B64);
        let plain = decrypt_with(&FIXTURE_KEY, &FIXTURE_NONCE, &ct).unwrap();
        assert_eq!(plain, FIXTURE_PLAIN.as_bytes());
        assert!(decrypt_with(&[9u8; 32], &FIXTURE_NONCE, &ct).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_roundtrip() {
        let data = b"0123456789abcdef0123456789abcdef";
        let blob = dpapi_protect(data).unwrap();
        assert_ne!(blob.as_slice(), data.as_slice());
        assert_eq!(dpapi_unprotect(&blob).unwrap(), data.to_vec());
    }

    #[test]
    fn roundtrip_save_and_load() {
        let dir = tmp_dir();
        let mut vault = CredentialVault::load(dir.clone()).unwrap();
        vault.save("srv-1", "p@ssw0rd!").unwrap();
        vault.save("srv-2", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----").unwrap();

        let v = CredentialVault::load(dir.clone()).unwrap();
        assert_eq!(v.load_secret("srv-1").unwrap().as_deref(), Some("p@ssw0rd!"));
        assert_eq!(v.load_secret("srv-2").unwrap().as_deref(), Some("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"));
        assert_eq!(v.load_secret("missing").unwrap(), None);
    }

    #[test]
    fn delete_removes_entry() {
        let dir = tmp_dir();
        let mut vault = CredentialVault::load(dir.clone()).unwrap();
        vault.save("srv-1", "pw").unwrap();
        vault.delete("srv-1").unwrap();
        assert_eq!(vault.load_secret("srv-1").unwrap(), None);
        // Deleting a missing entry is a no-op.
        vault.delete("nope").unwrap();
    }

    #[test]
    fn reload_preserves_key_after_restart() {
        let dir = tmp_dir();
        let mut vault = CredentialVault::load(dir.clone()).unwrap();
        vault.save("srv-1", "pw").unwrap();
        drop(vault);
        // Simulates app restart: a fresh vault loads the same DPAPI-protected key.
        let vault = CredentialVault::load(dir.clone()).unwrap();
        assert_eq!(vault.load_secret("srv-1").unwrap().as_deref(), Some("pw"));
    }

    #[test]
    fn corrupted_file_falls_back_to_empty() {
        let dir = tmp_dir();
        let mut vault = CredentialVault::load(dir.clone()).unwrap();
        vault.save("srv-1", "pw").unwrap();
        fs::write(dir.join(FILE_NAME), "{{{not json").unwrap();
        let vault = CredentialVault::load(dir.clone()).unwrap();
        assert_eq!(vault.load_secret("srv-1").unwrap(), None);
    }
}
