use keyring::{Entry, Error as KeyringError};

const SERVICE: &str = "liren.project-graph";

fn entry(account: &str) -> Result<Entry, String> {
    if account.trim().is_empty() {
        return Err("凭据名称不能为空".to_string());
    }
    Entry::new(SERVICE, account).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn auth_secret_set(account: String, secret: String) -> Result<(), String> {
    entry(&account)?
        .set_password(&secret)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn auth_secret_get(account: String) -> Result<Option<String>, String> {
    match entry(&account)?.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn auth_secret_delete(account: String) -> Result<(), String> {
    match entry(&account)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}
