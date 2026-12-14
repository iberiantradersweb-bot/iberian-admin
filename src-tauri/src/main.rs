// En Windows (release) no abre la ventana negra de consola.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Iberian Admin: la interfaz (HTML/CSS/JS) vive en ../src; aquí está lo único que toca la red.
//!
//! Seguridad:
//!  - El token de administrador se guarda SOLO en la memoria de este proceso (`AppState`). JavaScript lo entrega una vez
//!    en `connect` y no vuelve a verlo: aunque la interfaz tuviera un fallo, no tendría de dónde sacarlo.
//!  - Las peticiones salen de Rust y solo a una dirección de Tailscale (guard::host_allowed) y a /api/admin/.
//!  - Nada de redirecciones, tiempo máximo de 15 s, sin cookies ni disco: al cerrar la app no queda rastro del token.

mod guard;

use std::sync::Mutex;
use std::time::Duration;

use reqwest::{Method, Url};
use serde_json::Value;
use tauri::State;

struct Conn {
    base: String,
    token: String,
}

struct AppState {
    conn: Mutex<Option<Conn>>,
    http: reqwest::Client,
}

/// Errores hacia la interfaz con el formato "CÓDIGO|mensaje" (código 0 = no se pudo ni conectar).
fn err(code: u16, msg: &str) -> String {
    format!("{code}|{msg}")
}

fn parse_base(raw: &str) -> Result<String, String> {
    let u = Url::parse(raw.trim()).map_err(|_| err(400, "La dirección del servidor no es válida."))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err(err(400, "La dirección debe empezar por http:// o https://"));
    }
    if !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some() {
        return Err(err(400, "Escribe solo la dirección, por ejemplo https://mi-vps.tailnet.ts.net:8443"));
    }
    if u.path() != "/" && !u.path().is_empty() {
        return Err(err(400, "La dirección no debe llevar ruta, solo servidor y puerto."));
    }
    let host = u.host_str().unwrap_or("");
    if !guard::host_allowed(host) {
        return Err(err(
            400,
            "Por seguridad solo se admiten direcciones de Tailscale (100.x.y.z o nombre .ts.net).",
        ));
    }
    Ok(u.as_str().trim_end_matches('/').to_string())
}

fn net_reason(e: &reqwest::Error) -> &'static str {
    if e.is_timeout() {
        "tiempo agotado"
    } else if e.is_connect() {
        "conexión rechazada"
    } else {
        "error de red"
    }
}

async fn send(
    http: &reqwest::Client,
    base: &str,
    token: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    if !guard::path_allowed(path) {
        return Err(err(400, "Ruta no permitida."));
    }
    let m = match method {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        _ => return Err(err(400, "Método no permitido.")),
    };
    let mut rb = http.request(m, format!("{base}{path}")).header("X-Admin-Token", token);
    if let Some(b) = body {
        rb = rb.json(&b);
    }
    let resp = rb.send().await.map_err(|e| {
        err(0, &format!("No se pudo conectar con el servidor ({}). ¿Está Tailscale activo?", net_reason(&e)))
    })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let json: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if status.is_success() {
        Ok(json)
    } else {
        let msg = json.get("error").and_then(|v| v.as_str()).unwrap_or(match status.as_u16() {
            404 => "El servidor no responde en esa ruta: ¿estás conectado por Tailscale?",
            _ => "Error del servidor.",
        });
        Err(err(status.as_u16(), msg))
    }
}

/// Comprueba el token contra /api/admin/ping y, si vale, lo deja en memoria.
#[tauri::command]
async fn connect(state: State<'_, AppState>, base: String, token: String) -> Result<Value, String> {
    let base = parse_base(&base)?;
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err(err(401, "Introduce el token de administrador."));
    }
    let r = send(&state.http, &base, &token, "GET", "/api/admin/ping", None).await?;
    if let Ok(mut g) = state.conn.lock() {
        *g = Some(Conn { base, token });
    }
    Ok(r)
}

/// Petición a la API de administración con el token guardado.
#[tauri::command]
async fn api(state: State<'_, AppState>, method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let (base, token) = {
        let g = state.conn.lock().map_err(|_| err(500, "Estado interno bloqueado."))?;
        match g.as_ref() {
            Some(c) => (c.base.clone(), c.token.clone()),
            None => return Err(err(401, "Sin conexión: introduce el token.")),
        }
    };
    let r = send(&state.http, &base, &token, &method.to_uppercase(), &path, body).await;
    if matches!(&r, Err(e) if e.starts_with("401|")) {
        if let Ok(mut g) = state.conn.lock() {
            *g = None; // el servidor rechazó el token: se olvida
        }
    }
    r
}

/// Olvida el token (botón «Cerrar conexión» y bloqueo por inactividad).
#[tauri::command]
fn disconnect(state: State<'_, AppState>) {
    if let Ok(mut g) = state.conn.lock() {
        *g = None;
    }
}

fn main() {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("no se pudo crear el cliente HTTP");
    tauri::Builder::default()
        .manage(AppState { conn: Mutex::new(None), http })
        .invoke_handler(tauri::generate_handler![connect, api, disconnect])
        .run(tauri::generate_context!())
        .expect("error al iniciar Iberian Admin");
}
