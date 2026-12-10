//! Parser HID report descriptor minimal: menghitung panjang tiap report (input/output/feature)
//! per Report ID, supaya UI bisa mendapatkan info yang sama seperti `HIDDevice.collections` di WebHID.

use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Report {
    pub id: u8,
    pub len: usize, // byte, tanpa byte Report ID
}

#[derive(Debug, Default, Clone, Serialize, PartialEq)]
pub struct Reports {
    pub input: Vec<Report>,
    pub output: Vec<Report>,
    pub feature: Vec<Report>,
}

#[derive(Clone, Copy, Default)]
struct Globals {
    report_size: u32,
    report_count: u32,
    report_id: u8,
}

pub fn parse(desc: &[u8]) -> Reports {
    let mut g = Globals::default();
    let mut stack: Vec<Globals> = Vec::new();
    // (jenis, id) -> bit
    let mut bits: BTreeMap<(u8, u8), u32> = BTreeMap::new();
    let mut i = 0;
    while i < desc.len() {
        let prefix = desc[i];
        if prefix == 0xFE {
            // long item: [FE, size, tag, data...]
            let size = *desc.get(i + 1).unwrap_or(&0) as usize;
            i += 3 + size;
            continue;
        }
        let size = match prefix & 3 {
            3 => 4,
            n => n as usize,
        };
        let mut val: u32 = 0;
        for k in 0..size {
            val |= (*desc.get(i + 1 + k).unwrap_or(&0) as u32) << (8 * k);
        }
        let typ = (prefix >> 2) & 3;
        let tag = prefix >> 4;
        match (typ, tag) {
            (1, 7) => g.report_size = val,
            (1, 8) => g.report_id = val as u8,
            (1, 9) => g.report_count = val,
            (1, 10) => stack.push(g),
            (1, 11) => g = stack.pop().unwrap_or(g),
            (0, 8) | (0, 9) | (0, 11) => {
                let kind = tag; // 8 input, 9 output, 11 feature
                *bits.entry((kind, g.report_id)).or_insert(0) += g.report_size * g.report_count;
            }
            _ => {}
        }
        i += 1 + size;
    }
    let mut r = Reports::default();
    for ((kind, id), b) in bits {
        let rep = Report { id, len: (b as usize + 7) / 8 };
        match kind {
            8 => r.input.push(rep),
            9 => r.output.push(rep),
            _ => r.feature.push(rep),
        }
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vendor_feature_64_byte_tanpa_report_id() {
        // Usage Page 0xFFFF, Usage 2, Collection, Report Size 8, Count 64, Feature, End
        let d = [0x06, 0xFF, 0xFF, 0x09, 0x02, 0xA1, 0x01, 0x75, 0x08, 0x95, 0x40, 0xB1, 0x02, 0xC0];
        let r = parse(&d);
        assert_eq!(r.feature, vec![Report { id: 0, len: 64 }]);
        assert!(r.input.is_empty() && r.output.is_empty());
    }

    #[test]
    fn report_id_terpisah_per_jenis() {
        let d = [
            0x06, 0x55, 0xFF, 0x09, 0x02, 0xA1, 0x01, //
            0x85, 0x06, 0x75, 0x08, 0x95, 0x3F, 0x81, 0x02, // input id 6, 63 byte
            0x85, 0x06, 0x95, 0x3F, 0x91, 0x02, // output id 6, 63 byte
            0xC0,
        ];
        let r = parse(&d);
        assert_eq!(r.input, vec![Report { id: 6, len: 63 }]);
        assert_eq!(r.output, vec![Report { id: 6, len: 63 }]);
    }
}
