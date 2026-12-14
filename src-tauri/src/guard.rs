//! Reglas de seguridad de la app, sin dependencias para poder probarlas con `cargo test`.
//! Toda petición sale de Rust (no de JavaScript) y solo puede ir a una dirección de Tailscale y a /api/admin/.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

fn tailscale_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 100 && (o[1] & 0xC0) == 64 // 100.64.0.0/10 (CGNAT, el rango de Tailscale)
}

fn tailscale_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    s[0] == 0xfd7a && s[1] == 0x115c && s[2] == 0xa1e0 // fd7a:115c:a1e0::/48
}

/// ¿Es `host` un destino permitido? IPs de Tailscale, nombres MagicDNS (*.ts.net) o este mismo equipo (pruebas).
pub fn host_allowed(host: &str) -> bool {
    let h = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" {
        return true;
    }
    if let Some(stem) = h.strip_suffix(".ts.net") {
        return !stem.is_empty() && stem.split('.').all(|p| !p.is_empty());
    }
    match h.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => tailscale_v4(ip) || ip.is_loopback(),
        Ok(IpAddr::V6(ip)) => tailscale_v6(ip) || ip.is_loopback(),
        Err(_) => false,
    }
}

/// Solo se permite hablar con la API de administración.
pub fn path_allowed(path: &str) -> bool {
    path.starts_with("/api/admin/")
        && !path.contains("..")
        && !path.contains('\\')
        && !path.contains('#')
        && !path.contains('@')
        && !path.chars().any(|c| c.is_control() || c == ' ')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for ok in ["100.64.0.1", "100.101.102.103", "100.127.255.254", "127.0.0.1", "localhost", "[::1]",
                   "iberian.tail1234.ts.net", "[fd7a:115c:a1e0::1]", "VPS.TAIL1.TS.NET"] {
            assert!(host_allowed(ok), "{ok} debería permitirse");
        }
        for bad in ["8.8.8.8", "100.63.255.255", "100.128.0.1", "192.168.1.5", "10.0.0.1", "evil.com", "ts.net",
                    ".ts.net", "a..ts.net", "evil.com.ts.net.evil.com", "[2001:db8::1]", "tail1234.ts.net.evil.com", ""] {
            assert!(!host_allowed(bad), "{bad} NO debería permitirse");
        }
    }

    #[test]
    fn paths() {
        assert!(path_allowed("/api/admin/ping"));
        assert!(path_allowed("/api/admin/access?limit=100&q=1.2.3.4"));
        for bad in ["/api/login", "/api/adminx", "api/admin/ping", "/api/admin/../me", "/api/admin/x@evil.com",
                    "/api/admin/a b", "//evil.com/api/admin/", "/api/admin/\\x", "/api/admin/x#y"] {
            assert!(!path_allowed(bad), "{bad} NO debería permitirse");
        }
    }
}
