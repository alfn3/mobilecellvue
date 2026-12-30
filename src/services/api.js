import {
  canUseFirestoreStock,
  firestoreGetStok,
  firestoreBatchUpdateStok,
  firestoreSaveStockComment,
  firestoreDeleteStockComment,
  firestoreBatchTambahPengeluaran,
  firestoreEditPengeluaran,
  firestoreHapusPengeluaran
} from './firestoreApi'

const apiCache = new Map();
const CACHE_TTL = 30000; // 30 detik cache dalam memori untuk mencegah request berulang

function notifyAppsScriptAsync(action, payload) {
  const url = import.meta.env.VITE_API_URL;
  if (!url || url.includes('YOUR_SCRIPT_ID')) return;
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, payload })
  }).catch((err) => {
    console.warn(`Apps Script mirror ${action} failed:`, err);
  });
}

export async function callApi(action, payload, options = {}) {
  const { forceRefresh = false } = options;

  // Routing bertahap ke Firestore untuk aksi stok opname saat VITE_USE_FIRESTORE_STOCK=true
  if (canUseFirestoreStock()) {
    try {
      if (action === 'getStok') {
        const cacheKey = JSON.stringify({ action: 'fs_getStok', payload });
        const now = Date.now();
        if (!forceRefresh && apiCache.has(cacheKey)) {
          const cached = apiCache.get(cacheKey);
          if (now - cached.timestamp < CACHE_TTL) {
            return cached.data;
          }
        }
        const fsRes = await firestoreGetStok(payload);
        if (fsRes && fsRes.success) {
          apiCache.set(cacheKey, { data: fsRes, timestamp: now });
        }
        return fsRes;
      }
      if (action === 'batchUpdateStok') {
        clearApiCache();
        return await firestoreBatchUpdateStok(payload);
      }
      if (action === 'simpanLaporanSalah' || action === 'editLaporanSalah') {
        clearApiCache();
        const fsRes = await firestoreSaveStockComment(payload);
        if (fsRes && fsRes.success) {
          // Opsi A: tetap kirim ke Apps Script agar log sheet & bot WA (Fonnte) auto kirim pesan
          notifyAppsScriptAsync(action, payload);
        }
        return fsRes;
      }
      if (action === 'hapusLaporanSalah') {
        clearApiCache();
        const fsRes = await firestoreDeleteStockComment(payload);
        if (fsRes && fsRes.success) {
          notifyAppsScriptAsync(action, payload);
        }
        return fsRes;
      }
      if (action === 'batchTambahPengeluaran') {
        clearApiCache();
        return await firestoreBatchTambahPengeluaran(payload);
      }
      if (action === 'editPengeluaran') {
        clearApiCache();
        return await firestoreEditPengeluaran(payload);
      }
      if (action === 'hapusPengeluaran') {
        clearApiCache();
        return await firestoreHapusPengeluaran(payload);
      }
    } catch (fsErr) {
      console.error(`Firestore action ${action} failed:`, fsErr);
      return { success: false, msg: fsErr?.message || 'Gagal terhubung ke Firestore' };
    }
  }

  const url = import.meta.env.VITE_API_URL;
  
  if (!url || url.includes('YOUR_SCRIPT_ID')) {
    console.warn("API URL is not set or using placeholder.");
  }
  
  const cacheKey = JSON.stringify({ action, payload });
  const now = Date.now();

  // Kembalikan cache jika masih valid dan tidak force refresh (hanya untuk request read)
  const isReadAction = action === 'getStok' || action === 'getDashboardSummary' || action === 'getInfoPusat';
  if (isReadAction && !forceRefresh && apiCache.has(cacheKey)) {
    const cached = apiCache.get(cacheKey);
    if (now - cached.timestamp < CACHE_TTL) {
      return cached.data;
    }
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify({ action, payload: { ...payload, forceRefresh } })
    });
    
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
    const result = await response.json();
    if (result && result.success && isReadAction) {
      apiCache.set(cacheKey, { data: result, timestamp: now });
    }
    
    // Jika aksi mutasi (simpan/absen), bersihkan cache agar data terbaru langsung diambil
    if (!isReadAction) {
      clearApiCache();
    }

    return result;
  } catch (error) {
    console.error("API Call Failed:", error);
    let errorMsg = error.message;
    if (errorMsg === "Failed to fetch" || (errorMsg && errorMsg.includes("NetworkError"))) {
      errorMsg = "Tidak ada koneksi internet";
    }
    return { success: false, msg: errorMsg || "Koneksi ke server gagal" };
  }
}

export function clearApiCache() {
  apiCache.clear();
}
