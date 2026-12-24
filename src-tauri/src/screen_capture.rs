use base64::Engine as _;
use screenshots::Screen;
use uuid::Uuid;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenInfo {
    pub index: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub is_primary: bool,
}

pub fn list() -> Result<Vec<ScreenInfo>, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;
    Ok(screens
        .iter()
        .enumerate()
        .map(|(i, s)| ScreenInfo {
            index: i as u32,
            x: s.display_info.x,
            y: s.display_info.y,
            width: s.display_info.width,
            height: s.display_info.height,
            scale_factor: s.display_info.scale_factor,
            is_primary: s.display_info.is_primary,
        })
        .collect())
}

/// Captures the given monitor and returns a base64-encoded PNG string.
pub fn capture(monitor: u32) -> Result<String, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;
    let screen = screens
        .get(monitor as usize)
        .ok_or_else(|| format!("모니터 {monitor}를 찾을 수 없습니다"))?;
    let image = screen.capture().map_err(|e| e.to_string())?;

    // Save to temp file, read back, then delete.
    let path = std::env::temp_dir().join(format!("capture-{}.png", Uuid::new_v4()));
    image.save(&path).map_err(|e| e.to_string())?;
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&path);

    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}
