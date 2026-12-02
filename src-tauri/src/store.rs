use crate::models::{AppData, Favorite, Server};
use anyhow::{Context, Result};
use std::fs;
use std::path::PathBuf;

pub struct Store {
    path: PathBuf,
    data: AppData,
}

impl Store {
    pub fn load(app_data_dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&app_data_dir).context("create app data dir")?;
        let path = app_data_dir.join("store.json");
        let data = if path.exists() {
            let raw = fs::read_to_string(&path).context("read store.json")?;
            serde_json::from_str(&raw).unwrap_or_default()
        } else {
            AppData::default()
        };
        Ok(Self { path, data })
    }

    fn persist(&self) -> Result<()> {
        let raw = serde_json::to_string_pretty(&self.data).context("serialize store")?;
        fs::write(&self.path, raw).context("write store.json")?;
        Ok(())
    }

    pub fn list_servers(&self) -> Vec<Server> {
        self.data.servers.clone()
    }

    pub fn upsert_server(&mut self, server: Server) -> Result<Server> {
        if let Some(existing) = self.data.servers.iter_mut().find(|s| s.id == server.id) {
            *existing = server.clone();
        } else {
            self.data.servers.push(server.clone());
        }
        self.persist()?;
        Ok(server)
    }

    pub fn delete_server(&mut self, id: &str) -> Result<()> {
        self.data.servers.retain(|s| s.id != id);
        self.data.favorites.retain(|f| f.server_id != id);
        self.persist()?;
        Ok(())
    }

    pub fn get_server(&self, id: &str) -> Option<Server> {
        self.data.servers.iter().find(|s| s.id == id).cloned()
    }

    pub fn list_favorites(&self, server_id: &str) -> Vec<Favorite> {
        let mut items: Vec<_> = self
            .data
            .favorites
            .iter()
            .filter(|f| f.server_id == server_id)
            .cloned()
            .collect();
        items.sort_by_key(|f| f.sort_order);
        items
    }

    pub fn upsert_favorite(&mut self, favorite: Favorite) -> Result<Favorite> {
        if let Some(existing) = self.data.favorites.iter_mut().find(|f| f.id == favorite.id) {
            *existing = favorite.clone();
        } else {
            self.data.favorites.push(favorite.clone());
        }
        self.persist()?;
        Ok(favorite)
    }

    pub fn delete_favorite(&mut self, id: &str) -> Result<()> {
        self.data.favorites.retain(|f| f.id != id);
        self.persist()?;
        Ok(())
    }

    pub fn get_default_env_dir(&self) -> String {
        self.data.default_env_dir.clone()
    }

    pub fn set_default_env_dir(&mut self, path: String) -> Result<()> {
        self.data.default_env_dir = path;
        self.persist()?;
        Ok(())
    }

    pub fn get_approval_ini_docs_path(&self) -> String {
        self.data.approval_ini_docs_path.clone()
    }

    pub fn set_approval_ini_docs_path(&mut self, path: String) -> Result<()> {
        self.data.approval_ini_docs_path = path;
        self.persist()?;
        Ok(())
    }

    pub fn get_ai_base_url(&self) -> String {
        self.resolve_active_provider().base_url
    }

    pub fn get_ai_model(&self) -> String {
        self.resolve_active_provider().model
    }

    /// Ensure at least one provider exists, migrating from legacy single
    /// `ai_base_url`/`ai_model` fields when the provider list is empty.
    fn ensure_ai_providers_migrated(&mut self) -> bool {
        if !self.data.ai_providers.is_empty() {
            return false;
        }
        let base_url = {
            let v = self.data.ai_base_url.trim();
            if v.is_empty() {
                crate::ai::DEFAULT_AI_BASE_URL.to_string()
            } else {
                v.to_string()
            }
        };
        let model = {
            let v = self.data.ai_model.trim();
            if v.is_empty() {
                crate::ai::DEFAULT_AI_MODEL.to_string()
            } else {
                v.to_string()
            }
        };
        let provider = crate::models::AiProvider {
            id: uuid::Uuid::new_v4().to_string(),
            name: "Default".to_string(),
            base_url,
            model,
        };
        self.data.active_ai_provider_id = provider.id.clone();
        self.data.ai_providers.push(provider);
        true
    }

    /// Migrate legacy config and persist if anything changed.
    pub fn migrate_ai_providers(&mut self) -> Result<()> {
        if self.ensure_ai_providers_migrated() {
            self.persist()?;
        }
        Ok(())
    }

    pub fn list_ai_providers(&self) -> Vec<crate::models::AiProvider> {
        self.data.ai_providers.clone()
    }

    pub fn active_ai_provider_id(&self) -> String {
        self.data.active_ai_provider_id.clone()
    }

    /// Return the active provider, falling back to the first provider or the
    /// hardcoded defaults when nothing is configured.
    pub fn resolve_active_provider(&self) -> crate::models::AiProvider {
        let active_id = self.data.active_ai_provider_id.trim();
        if let Some(p) = self
            .data
            .ai_providers
            .iter()
            .find(|p| p.id == active_id)
            .or_else(|| self.data.ai_providers.first())
        {
            return p.clone();
        }
        crate::models::AiProvider {
            id: String::new(),
            name: "Default".to_string(),
            base_url: crate::ai::DEFAULT_AI_BASE_URL.to_string(),
            model: crate::ai::DEFAULT_AI_MODEL.to_string(),
        }
    }

    pub fn upsert_ai_provider(
        &mut self,
        provider: crate::models::AiProvider,
    ) -> Result<crate::models::AiProvider> {
        if let Some(existing) = self
            .data
            .ai_providers
            .iter_mut()
            .find(|p| p.id == provider.id)
        {
            *existing = provider.clone();
        } else {
            self.data.ai_providers.push(provider.clone());
        }
        // If no active provider is set, make this one active.
        if self.data.active_ai_provider_id.trim().is_empty() {
            self.data.active_ai_provider_id = provider.id.clone();
        }
        self.persist()?;
        Ok(provider)
    }

    pub fn delete_ai_provider(&mut self, id: &str) -> Result<()> {
        self.data.ai_providers.retain(|p| p.id != id);
        if self.data.active_ai_provider_id == id {
            self.data.active_ai_provider_id = self
                .data
                .ai_providers
                .first()
                .map(|p| p.id.clone())
                .unwrap_or_default();
        }
        self.persist()?;
        Ok(())
    }

    pub fn set_active_ai_provider(&mut self, id: &str) -> Result<()> {
        if !self.data.ai_providers.iter().any(|p| p.id == id) {
            return Err(anyhow::anyhow!("프로바이더를 찾을 수 없습니다: {id}"));
        }
        self.data.active_ai_provider_id = id.to_string();
        self.persist()?;
        Ok(())
    }

    pub fn list_linked_programs(&self) -> Vec<crate::models::LinkedProgram> {
        self.data.linked_programs.clone()
    }

    pub fn save_linked_programs(
        &mut self,
        programs: Vec<crate::models::LinkedProgram>,
    ) -> Result<Vec<crate::models::LinkedProgram>> {
        self.data.linked_programs = programs;
        self.persist()?;
        Ok(self.data.linked_programs.clone())
    }

    /// Directory used when suggesting per-server env files.
    pub fn resolve_default_env_dir(&self) -> PathBuf {
        let configured = self.data.default_env_dir.trim();
        if configured.is_empty() {
            self.path
                .parent()
                .map(|p| p.join("env"))
                .unwrap_or_else(|| PathBuf::from("env"))
        } else {
            PathBuf::from(configured)
        }
    }

    #[allow(dead_code)]
    pub fn suggest_env_file_path(&self, server_name: &str) -> PathBuf {
        self.suggest_env_file_path_with_host(server_name, "")
    }

    /// Prefer ASCII slug from server name; if empty (e.g. Korean-only name), use host.
    pub fn suggest_env_file_path_with_host(&self, server_name: &str, host: &str) -> PathBuf {
        let slug = english_env_slug(server_name, host);
        self.resolve_default_env_dir().join(format!("{slug}.env"))
    }
}

/// Build an English-safe filename stem from server name, falling back to host.
/// Examples: `ProdApi`, `nh-web`, `10-30-9-164`
pub fn english_env_slug(server_name: &str, host: &str) -> String {
    let from_name = sanitize_filename(server_name);
    let name_has_ascii = server_name.chars().any(|c| c.is_ascii_alphanumeric());
    if name_has_ascii {
        return from_name;
    }
    let from_host = sanitize_filename(&host.trim().replace('.', "-").replace(':', "-"));
    if from_host != "server" {
        return from_host;
    }
    from_name
}

fn sanitize_filename(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' => c,
            '.' => '-',
            _ => '_',
        })
        .collect();
    let s = s
        .split(|c| c == '_' || c == '-')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let s = s.trim_matches(|c| c == '_' || c == '-').to_string();
    if s.is_empty() {
        "server".to_string()
    } else {
        s
    }
}
