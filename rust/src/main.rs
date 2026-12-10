//! Tanto PRO Control — versi Rust (Tauri + hidapi).
//! Rust hanya mengurus akses HID (enumerasi, feature/output report, input report).
//! Protokol mouse & tampilan dipakai bersama dengan versi Electron (folder ../src/renderer),
//! lewat shim `hid-tauri.js` yang meniru API WebHID.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod descriptor;

use descriptor::Reports;
use hidapi::{HidApi, HidDevice};
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::CString;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, State};

const VID: u16 = 0x3151;

struct AppState {
    api: Mutex<HidApi>,
    writers: Mutex<HashMap<String, Arc<Mutex<HidDevice>>>>,
    readers: Mutex<HashMap<String, Arc<AtomicBool>>>,
    descs: Mutex<HashMap<String, Reports>>,
}

#[derive(Serialize, Clone)]
struct Collection {
    path: String,
    group: String, // collection dari perangkat fisik yang sama punya group sama
    vendor_id: u16,
    product_id: u16,
    product: String,
    usage_page: u16,
    usage: u16,
    reports: Reports,
}

#[derive(Serialize, Clone)]
struct InputEvent {
    path: String,
    data: Vec<u8>, // [report id, ...data]
}

/// Buang bagian "&colNN" dari path Windows supaya collection satu perangkat bisa dikelompokkan.
fn group_of(path: &str) -> String {
    // \\?\HID#<id perangkat>&ColNN#<instance>#{guid} -> ambil <id perangkat> saja
    let lower = path.to_lowercase();
    let lower = lower.split('#').nth(1).unwrap_or(&lower).to_string();
    match lower.find("&col") {
        Some(i) => {
            let rest = &lower[i + 4..];
            let digits = rest.chars().take_while(|c| c.is_ascii_hexdigit()).count();
            format!("{}{}", &lower[..i], &rest[digits..])
        }
        None => lower,
    }
}

fn cpath(path: &str) -> Result<CString, String> {
    CString::new(path).map_err(|e| e.to_string())
}

fn read_reports(api: &HidApi, path: &str) -> Reports {
    let Ok(dev) = api.open_path(&cpath(path).unwrap_or_default()) else {
        return Reports::default();
    };
    let mut buf = [0u8; 4096];
    match dev.get_report_descriptor(&mut buf) {
        Ok(n) => descriptor::parse(&buf[..n]),
        Err(_) => Reports::default(),
    }
}

#[tauri::command]
fn hid_list(state: State<AppState>) -> Result<Vec<Collection>, String> {
    let mut api = state.api.lock().unwrap();
    api.refresh_devices().map_err(|e| e.to_string())?;
    let infos: Vec<_> = api
        .device_list()
        .filter(|d| d.vendor_id() == VID)
        .map(|d| {
            (
                d.path().to_string_lossy().to_string(),
                d.vendor_id(),
                d.product_id(),
                d.product_string().unwrap_or("").to_string(),
                d.usage_page(),
                d.usage(),
            )
        })
        .collect();
    let mut descs = state.descs.lock().unwrap();
    let mut out = Vec::new();
    for (path, vid, pid, product, usage_page, usage) in infos {
        // Hanya collection vendor (>= 0xFF00) yang dibuka; mouse/keyboard dikunci Windows.
        let reports = if usage_page >= 0xFF00 {
            descs.entry(path.clone()).or_insert_with(|| read_reports(&api, &path)).clone()
        } else {
            Reports::default()
        };
        out.push(Collection {
            group: group_of(&path),
            path,
            vendor_id: vid,
            product_id: pid,
            product,
            usage_page,
            usage,
            reports,
        });
    }
    Ok(out)
}

fn writer(state: &AppState, path: &str) -> Result<Arc<Mutex<HidDevice>>, String> {
    let mut w = state.writers.lock().unwrap();
    if let Some(d) = w.get(path) {
        return Ok(d.clone());
    }
    let dev = state.api.lock().unwrap().open_path(&cpath(path)?).map_err(|e| e.to_string())?;
    let d = Arc::new(Mutex::new(dev));
    w.insert(path.to_string(), d.clone());
    Ok(d)
}

/// Buka collection: siapkan handle tulis dan thread pembaca input report.
#[tauri::command]
fn hid_open(app: AppHandle, state: State<AppState>, path: String, numbered: bool) -> Result<(), String> {
    writer(&state, &path)?;
    let mut readers = state.readers.lock().unwrap();
    if readers.contains_key(&path) {
        return Ok(());
    }
    let reader = state.api.lock().unwrap().open_path(&cpath(&path)?).map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    readers.insert(path.clone(), stop.clone());
    thread::spawn(move || {
        let mut buf = [0u8; 1024];
        while !stop.load(Ordering::Relaxed) {
            match reader.read_timeout(&mut buf, 100) {
                Ok(0) => {}
                Ok(n) => {
                    // hidapi membuang byte ID bila report tidak bernomor; samakan jadi [id, ...data]
                    let data = if numbered { buf[..n].to_vec() } else { [&[0u8][..], &buf[..n]].concat() };
                    let _ = app.emit("hid-input", InputEvent { path: path.clone(), data });
                }
                Err(_) => break, // perangkat dicabut / tidur
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn hid_close(state: State<AppState>, path: String) {
    if let Some(stop) = state.readers.lock().unwrap().remove(&path) {
        stop.store(true, Ordering::Relaxed);
    }
    state.writers.lock().unwrap().remove(&path);
}

/// data = [report id, ...isi]
#[tauri::command]
fn hid_send_feature(state: State<AppState>, path: String, data: Vec<u8>) -> Result<(), String> {
    let d = writer(&state, &path)?;
    let res = d.lock().unwrap().send_feature_report(&data).map_err(|e| e.to_string());
    if res.is_err() {
        state.writers.lock().unwrap().remove(&path);
    }
    res
}

/// Mengembalikan [report id, ...isi] sepanjang len + 1
#[tauri::command]
fn hid_get_feature(state: State<AppState>, path: String, id: u8, len: usize) -> Result<Vec<u8>, String> {
    let d = writer(&state, &path)?;
    let mut buf = vec![0u8; len + 1];
    buf[0] = id;
    let res = d.lock().unwrap().get_feature_report(&mut buf).map_err(|e| e.to_string());
    if res.is_err() {
        state.writers.lock().unwrap().remove(&path);
    }
    res.map(|_| buf)
}

/// Output report, data = [report id, ...isi]
#[tauri::command]
fn hid_write(state: State<AppState>, path: String, data: Vec<u8>) -> Result<(), String> {
    let d = writer(&state, &path)?;
    let res = d.lock().unwrap().write(&data).map(|_| ()).map_err(|e| e.to_string());
    if res.is_err() {
        state.writers.lock().unwrap().remove(&path);
    }
    res
}

fn main() {
    let api = HidApi::new().expect("Gagal inisialisasi HID");
    tauri::Builder::default()
        .manage(AppState {
            api: Mutex::new(api),
            writers: Mutex::new(HashMap::new()),
            readers: Mutex::new(HashMap::new()),
            descs: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            hid_list,
            hid_open,
            hid_close,
            hid_send_feature,
            hid_get_feature,
            hid_write
        ])
        .run(tauri::generate_context!())
        .expect("Gagal menjalankan aplikasi");
}

#[cfg(test)]
mod tests {
    use super::group_of;

    #[test]
    fn group_menyatukan_collection_satu_perangkat() {
        let a = r"\\?\HID#{00001812-0000-1000-8000-00805f9b34fb}_Dev_VID&023151_PID&402c_REV&0300_f4ee25b5602b&Col06#9&33f54a92&0&0005#{4d1e55b2}";
        let b = r"\\?\HID#{00001812-0000-1000-8000-00805f9b34fb}_Dev_VID&023151_PID&402c_REV&0300_f4ee25b5602b&Col02#9&33f54a92&0&0001#{4d1e55b2}";
        assert_eq!(group_of(a), group_of(b));
        assert_eq!(group_of(a), "{00001812-0000-1000-8000-00805f9b34fb}_dev_vid&023151_pid&402c_rev&0300_f4ee25b5602b");
    }
}
