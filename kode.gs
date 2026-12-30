/**
 * ============================================================================
 * BACKEND - HYBRID CACHING IMPLEMENTATION
 * ============================================================================
 * 
 * Perbaikan:
 * ✅ Add metadata untuk client (cache status, TTL, timestamp)
 * ✅ Smart cache invalidation
 * ✅ Return signal untuk client action
 * ✅ Cache validation
 */

const CONFIG = {
  DB_ID: '1iz7B7MzBqIU4u72N4SyoeOA0NTA4EiNnYSIHE8hDpV0',
  STOK_ID: '1m3Kzzw0H84NVxBXmhIvcrQDQ6q2MmciTmbwV_cqKtJY',
  FOTO_FOLDER_ID: '16nDd0ozjr6eR3JcKmyBEnB-16HDqa9jb',
  NOTIF_EMAIL: 'alfiannurhuda77@gmail.com',
  FONNTE_TOKEN: 'vNkPPChGgZQZXzJxE927', // Masukkan Token API Fonnte Anda di sini
  FONNTE_TARGET: '628156665292-1474669748@g.us', // Masukkan Nomor WhatsApp Tujuan di sini (Misal: '08123456789')
  MAX_EXECUTION_TIME: 25000,
  SLOW_EXECUTION_THRESHOLD: 5000,
  
  // ✅ Cache configuration
  CACHE_TTL_STOK: 1800,        // 30 menit untuk stok
  CACHE_TTL_DASHBOARD: 300,    // 5 menit untuk dashboard
  CACHE_TTL_REPORTED: 7200     // 2 jam untuk laporan
};

// ============================================================================
// EXECUTION TIMER
// ============================================================================

class ExecutionTimer {
  constructor(maxTime = CONFIG.MAX_EXECUTION_TIME) {
    this.startTime = new Date().getTime();
    this.maxTime = maxTime;
  }

  isTimeout() {
    return (new Date().getTime() - this.startTime) > this.maxTime;
  }

  getElapsed() {
    return new Date().getTime() - this.startTime;
  }

  getRemainingTime() {
    const elapsed = this.getElapsed();
    return Math.max(0, this.maxTime - elapsed);
  }

  isSlow() {
    return this.getElapsed() > CONFIG.SLOW_EXECUTION_THRESHOLD;
  }

  logError(actionName, errorMsg) {
    const elapsed = this.getElapsed();
    Logger.log(`❌ [ERROR] ${actionName}: ${errorMsg} (${elapsed}ms)`);
    logExecutionMetric(actionName, elapsed, "ERROR", errorMsg);
  }

  logMetric(actionName) {
    const elapsed = this.getElapsed();
    const status = this.isTimeout() ? "TIMEOUT" : "OK";
    const level = this.isSlow() ? "⚠️ SLOW" : "✅";
    
    Logger.log(`${level} [${status}] ${actionName}: ${elapsed}ms`);
    
    if (this.isSlow() || status === "TIMEOUT") {
      logExecutionMetric(actionName, elapsed, status, "");
    }
  }
}

function logExecutionMetric(action, executionTime, status, errorMsg = "") {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("execution_metrics");
    
    if (!sheet) {
      sheet = ss.insertSheet("execution_metrics");
      sheet.appendRow(["Timestamp", "Action", "Execution Time (ms)", "Status", "Error Message"]);
    }
    
    // Auto-update header if Error Message column is missing
    if (sheet.getRange("E1").getValue() !== "Error Message") {
      sheet.getRange("E1").setValue("Error Message");
    }
    
    sheet.appendRow([new Date(), action, executionTime, status, String(errorMsg)]);
  } catch (err) {
    Logger.log("Metrics logging error: " + err);
  }
}

// ============================================================================
// MAIN REQUEST HANDLER
// ============================================================================

function doPost(e) {
  const timer = new ExecutionTimer();
  let action = "UNKNOWN";
  
  try {
    const request = JSON.parse(e.postData.contents);
    action = request.action;
    const payload = request.payload;
    
    let result = {};

    switch(action) {
      case 'login':
        result = loginUser(payload);
        break;
      case 'getStok':
        result = getStokMobileOptimized(payload.toko, payload.forceRefresh);
        break;
      case 'simpanAbsensi':
        result = simpanAbsensi(payload);
        break;
      case 'batchUpdateStok':
        result = batchUpdateStokMobileOptimized(payload);
        break;
      case 'batchTambahPengeluaran':
        result = batchTambahPengeluaranMobile(payload);
        break;
      case 'gantiKataSandi':
        result = gantiKataSandi(payload);
        break;
      case 'simpanLaporanSalah':
        result = simpanLaporanSalah(payload);
        break;
      case 'editLaporanSalah':
        result = editLaporanSalahMobile(payload);
        break;
      case 'hapusLaporanSalah':
        result = hapusLaporanSalahMobile(payload);
        break;
      case 'tambahPengeluaran':
        result = tambahPengeluaranMobile(payload);
        break;
      case 'hapusPengeluaran':
        result = hapusPengeluaranMobile(payload);
        break;
      case 'editPengeluaran':
        result = editPengeluaranMobileOptimized(payload);
        break;

      case 'getAnalisisMingguan':
        result = getAnalisisMingguan(payload.toko);
        break;
      case 'getInfoPusat':
        result = getInfoPusat(payload.toko);
        break;
      default:
        result = response(false, "Action tidak ditemukan");
    }

    if (timer.isTimeout()) {
      Logger.log(`⚠️ TIMEOUT RISK: Action ${action} approaching limit`);
      result = response(false, "Execution timeout");
    }

    timer.logMetric(action);

    return ContentService.createTextOutput(JSON.stringify(result))
                         .setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    timer.logError("doPost_GLOBAL_" + action, error.toString());
    return ContentService.createTextOutput(JSON.stringify(
      response(false, error.toString())
    )).setMimeType(ContentService.MimeType.JSON);
  }
}

// ============================================================================
// GET REQUEST HANDLER (Mencegah error di log jika URL dibuka langsung)
// ============================================================================
function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    success: true,
    msg: "Backend API MobileCell berjalan normal. Silakan gunakan POST method.",
    timestamp: new Date().getTime()
  })).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// ✅ OPTIMIZED: getStokMobileOptimized dengan HYBRID CACHING
// ============================================================================

function getStokMobileOptimized(toko, forceRefresh = false) {
  try {
    const sheetName = resolveSheetName(toko);
    const cacheKey = 'STOK_' + sheetName;
    const cache = CacheService.getScriptCache();
    
    // ✅ Check cache first (ALWAYS)
    if (!forceRefresh) {
      const cachedData = cache.get(cacheKey);
      if (cachedData) {
        try {
          const parsed = JSON.parse(cachedData);
          
          // ✅ Return with cache metadata
          return response(true, "Sukses (Cached)", parsed, {
            cached: true,
            timestamp: new Date().getTime(),
            ttl: CONFIG.CACHE_TTL_STOK * 1000,  // Convert to ms
            clientAction: null  // No action needed
          });
        } catch (parseErr) {
          Logger.log("Cache parse error, falling through to full load");
          cache.remove(cacheKey);
        }
      }
    }

    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID);
    const sheet = ss.getSheetByName(sheetName);
    if(!sheet) return response(false, `Data toko '${sheetName}' tidak ditemukan.`);

    // ✅ Single batch range read (1 RPC call!)
    const allData = sheet.getRange("A1:S307").getDisplayValues();
    
    const rawValues = allData.slice(2, 307).map(r => r.slice(1, 9));
    const pengData = allData.slice(14, 28).map(r => r.slice(13, 18));
    const uangData = allData.slice(47, 57).map(r => r.slice(10, 12));
    const saldoData = allData.slice(64, 65).map(r => r.slice(13, 19))[0];

    const START_ROW_RAW = 3;
    let results = [];

    const parseStandard = (r, cat, brand, rowIdx) => ({ 
      kategori: cat, brand: brand || r[0], nama: r[1], 
      awal: r[2], topup: r[3], stok: r[4], harga: r[6]||'0', 
      tipe: 'barang', row: START_ROW_RAW + rowIdx
    });

    // Process Barang
    let curBrand = 'Perdana';
    rawValues.slice(0, 43).forEach((r, i) => { 
      if(r[0] && r[0]!=='-') curBrand = r[0]; 
      if(r[1] && r[1]!=='#N/A') results.push(parseStandard(r, 'Perdana', curBrand, i)); 
    });
    rawValues.slice(46, 128).forEach((r, i) => { 
      let realIdx = i + 46;
      if(r[0] && r[0]!=='-') curBrand = r[0]; 
      if(r[1] && r[1]!=='#N/A') results.push(parseStandard(r, 'Voucher', curBrand, realIdx)); 
    });
    let curAccBrand = '-';
    const validAccBrands = ['KABEL DATA TOPLES', 'OTG', 'KEPALA CHARGER', 'EARPHONE', 'MMC', 'FLASH DISK', 'TRAVEL CHARGER', 'POWERBANK'];

    rawValues.slice(133, 305).forEach((r, i) => { 
      let realIdx = i + 133;
      if(r[0] && r[0] !== "#N/A" && r[0] !== "-") {
        const colB = String(r[0]).trim();
        const colBUpper = colB.toUpperCase();

        const matchedBrand = validAccBrands.find(b => colBUpper.includes(b));
        
        if (matchedBrand) {
          curAccBrand = matchedBrand;
          // Cek apakah ini sekadar baris header (tidak ada stok & harga)
          const stokAwal = String(r[2] || "").trim();
          const harga = String(r[6] || "").trim();
          if (stokAwal === "" && harga === "") {
             return; // Skip baris murni header
          }
        }

        results.push({ 
          kategori: 'Aksesoris', brand: curAccBrand, nama: colB, 
          awal: r[2], topup: r[3], stok: r[4], harga: r[6]||'0', 
          tipe: 'barang', row: START_ROW_RAW + realIdx
        });
      }
    });

    // Process Pengeluaran
    pengData.forEach((r, i) => { 
      if(r[0] || r[4]) results.push({ 
        kategori:'Pengeluaran', row: 15+i, nama: r[4]||'Biaya', 
        harga: r[0]||'0', tipe:'uang' 
      }); 
    });

    // Process Uang Cash
    for(let i=0; i<10; i++) { 
      const r = uangData[i] || ["",""]; 
      results.push({ 
        kategori:'Uang', row: 48+i, nama: r[1], 
        harga: r[0]||'0', tipe:'info', urut: i 
      }); 
    }

    // Process Saldo Listrik
    if(saldoData) { 
      results.push({ 
        kategori:'Elektrik', row: 65, nama:'Saldo Listrik', 
        awal: saldoData[0]||'0', topup: saldoData[3]||'0', 
        stok: saldoData[5]||'0', tipe:'saldo' 
      }); 
    }

    // ✅ Get reported items dari cache (separate cache layer)
    const reportedItems = getReportedItemsFromCache(sheetName, toko, forceRefresh);

    // Apply reported flags dengan helper function
    results = results.map(item => {
      if (item.tipe !== "barang" && item.tipe !== "saldo") return item;

      const { key: pKeyWithBrand } = normalizeProductKey(item.brand, item.nama);
      
      const nameWithoutBrand = String(item.nama || "")
        .trim().replace(/\s+/g, "-").toLowerCase().replace(/-+/g, "-").trim();

      let reported = reportedItems[pKeyWithBrand];
      if (!reported) reported = reportedItems[nameWithoutBrand];
      if (!reported) {
        reported = {
          awal: false, topup: false, 
          keteranganAwal: "", keteranganTopup: "", 
          barisAwal: "", barisTopup: ""
        };
      }

      return {
        ...item,
        awalReported: reported.awal,
        topupReported: reported.topup,
        awalReportedVal: reported.keteranganAwal || "",
        topupReportedVal: reported.keteranganTopup || "",
        rowAwal: reported.barisAwal || "",
        rowTopup: reported.barisTopup || ""
      };
    });

    // ✅ Cache results dengan TTL lebih panjang untuk client-side caching
    const jsonStr = JSON.stringify(results);
    if (jsonStr.length < 100000) {
      cache.put(cacheKey, jsonStr, CONFIG.CACHE_TTL_STOK);
    }

    // ✅ Return with metadata untuk hybrid caching
    return response(true, "Data Loaded", results, {
      cached: false,
      timestamp: new Date().getTime(),
      ttl: CONFIG.CACHE_TTL_STOK * 1000,  // Convert to ms
      clientAction: "SAVE_CACHE"  // Signal to save di localStorage
    });

  } catch (e) { 
    return response(false, "Gagal Load: " + e.toString()); 
  }
}

// ============================================================================
// ✅ HELPER: normalizeProductKey untuk consistent matching
// ============================================================================

function normalizeProductKey(brand, nama) {
  const brandNorm = String(brand || "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .replace(/-+/g, "-")
    .trim();
  
  const namaNorm = String(nama || "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .replace(/-+/g, "-")
    .trim();
  
  const hasBrand = brandNorm && 
                   brandNorm !== "-" && 
                   brandNorm !== "umum" && 
                   brandNorm !== "aksesoris";

  const key = (hasBrand ? `${brandNorm}-${namaNorm}` : namaNorm)
    .toLowerCase()
    .replace(/-+/g, "-")
    .trim();

  return { key, hasBrand };
}

// ============================================================================
// ✅ OPTIMIZED: getReportedItemsFromCache dengan timeout
// ============================================================================

function getReportedItemsFromCache(sheetName, toko, forceRefresh = false) {
  const timer = new ExecutionTimer(8000);
  const cacheKey = 'REPORTED_' + sheetName;
  const cache = CacheService.getScriptCache();
  
  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  }

  let reportedItems = {};
  
  try {
    const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
    const shLog = ssDb.getSheetByName("log");

    if (shLog) {
      const dataLog = shLog.getDataRange().getValues();
      const targetStoreName = String(sheetName).toLowerCase().trim();
      const originalStoreName = String(toko).toLowerCase().trim();
      const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy");

      for (let i = 1; i < dataLog.length; i++) {
        if (i % 100 === 0 && timer.isTimeout()) {
          Logger.log("⚠️ Timeout in getReportedItems");
          break;
        }
        
        const row = dataLog[i];
        const logStatus = String(row[6]).toLowerCase().trim();
        const logKoreksi = row[7];
        if (logStatus !== "salah" || logKoreksi !== false) continue;

        const logToko = String(row[2]).toLowerCase().trim();
        if (logToko !== originalStoreName && logToko !== targetStoreName) continue;

        let isToday = false;
        if (row[0] instanceof Date) {
          isToday = Utilities.formatDate(row[0], Session.getScriptTimeZone(), "dd/MM/yyyy") === todayStr;
        } else {
          isToday = String(row[0]).includes(todayStr);
        }

        if (!isToday) continue;

        // ✅ Normalize produk name dengan consistent method
        const rawProduk = String(row[4]);
        const produkNorm = rawProduk
          .trim()
          .replace(/\s+/g, "-")
          .toLowerCase()
          .replace(/-+/g, "-")
          .trim();
        
        const komentar = String(row[5]);
        const isAwal = komentar.toLowerCase().includes("lapor awal");
        const isTopup = komentar.toLowerCase().includes("lapor topup");

        if (!reportedItems[produkNorm]) {
          reportedItems[produkNorm] = {
            awal: false, topup: false, 
            keteranganAwal: "", keteranganTopup: "", 
            barisAwal: null, barisTopup: null
          };
        }

        const sheetRowNumber = i + 1;

        if (isAwal) {
          reportedItems[produkNorm].awal = true;
          reportedItems[produkNorm].barisAwal = sheetRowNumber;
          const match = komentar.match(/lapor\s+awal[:\s]*([0-9]+)/i);
          reportedItems[produkNorm].keteranganAwal = match ? match[1] : "";
        }

        if (isTopup) {
          reportedItems[produkNorm].topup = true;
          reportedItems[produkNorm].barisTopup = sheetRowNumber;
          const match = komentar.match(/lapor\s+topup[:\s]*([0-9]+)/i);
          reportedItems[produkNorm].keteranganTopup = match ? match[1] : "";
        }
      }
    }
  } catch (err) {
    Logger.log("Error in getReportedItems: " + err.toString());
  }

  cache.put(cacheKey, JSON.stringify(reportedItems), CONFIG.CACHE_TTL_REPORTED);
  return reportedItems;
}

// ============================================================================
// ✅ OPTIMIZED: batchUpdateStok dengan smart invalidation
// ============================================================================

function batchUpdateStokMobileOptimized(payload) {
  try {
    const timer = new ExecutionTimer();
    
    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID);
    const sheetName = resolveSheetName(payload.toko);
    const sheet = ss.getSheetByName(sheetName);
    
    if (!sheet) return { success: false, msg: "Sheet tidak ditemukan" };

    // Validate data
    const validations = payload.items.map(item => validateStockData(item));
    const invalid = validations.filter(v => !v.valid);

    if (invalid.length > 0) {
      const errors = invalid.map((v, i) => `Item ${i+1}: ${v.errors.join(', ')}`).join(' | ');
      return { success: false, msg: `Data invalid: ${errors}` };
    }

    const colBValues = sheet.getRange("B1:B350").getValues();
    let updated = 0;
    let logData = [];
    const timeFormatted = "'" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");

    const updatesByCol = {};

    payload.items.forEach((item, idx) => {
      const rowNum = parseInt(item.row);
      const tipe = String(item.tipe || "barang").toLowerCase();
      
      let targetCol = 6;
      if (tipe === 'info') targetCol = 11;
      else if (tipe === 'saldo') targetCol = 19;
      else if (tipe === 'uang') targetCol = 14;

      if (!updatesByCol[targetCol]) updatesByCol[targetCol] = [];
      updatesByCol[targetCol].push({ row: rowNum, value: item.stokBaru });

      let displayNamaLog = item.nama;
      if (targetCol === 6) {
        for (let r = rowNum - 1; r >= 0; r--) {
          if (colBValues[r][0] && colBValues[r][0] !== "" && colBValues[r][0] !== "-") {
            displayNamaLog = colBValues[r][0] + ":" + item.nama;
            break;
          }
        }
      }

      logData.push([
        timeFormatted, payload.user, sheetName, item.kategori || "-", 
        displayNamaLog, `Update:${item.stokBaru}`, "Sukses", false
      ]);
      updated++;
      
      if (idx % 10 === 0 && timer.isTimeout()) {
        return { success: false, msg: `Timeout saat update item ke-${idx}` };
      }
    });

    // Batch update per column
    Object.keys(updatesByCol).forEach(col => {
      const colIdx = parseInt(col);
      const colUpdates = updatesByCol[col];
      const range = sheet.getRange(1, colIdx, 350, 1);
      const values = range.getValues();
      
      colUpdates.forEach(u => {
        values[u.row - 1][0] = u.value;
      });
      
      range.setValues(values);
    });

    // Batch insert log
    if (logData.length > 0) {
      const ssLog = SpreadsheetApp.openById(CONFIG.DB_ID);
      let shLog = ssLog.getSheetByName("log") || ssLog.insertSheet("log");
      shLog.getRange(shLog.getLastRow() + 1, 1, logData.length, 8).setValues(logData);
    }

    // ✅ SMART INVALIDATION - only after successful update
    try {
      const cache = CacheService.getScriptCache();
      cache.remove('STOK_' + sheetName);
      cache.remove('dash_sum_' + sheetName);
      cache.remove('REPORTED_' + sheetName);
    } catch(e){}

    timer.logMetric("batchUpdateStok");
    
    // ✅ Return signal untuk client clear cache
    return { 
      success: true, 
      msg: updated + " Data Berhasil Diupdate!",
      _clientAction: "REFRESH_CACHE"  // Signal to clear localStorage
    };

  } catch (e) {
    const timer = new ExecutionTimer(8000);
    timer.logError("batchUpdateStokMobileOptimized", e.toString());
    return { success: false, msg: "Gagal: " + e.toString() };
  }
}


// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function validateStockData(item) {
  if (!item || typeof item !== 'object') {
    return { valid: false, errors: ["Invalid item object"] };
  }
  
  const awal = parseInt(item.awal) || 0;
  const topup = parseInt(item.topup) || 0;
  const stok = parseInt(item.stok) || 0;
  
  const errors = [];
  
  if (awal < 0) errors.push("Awal tidak boleh negatif");
  if (topup < 0) errors.push("Topup tidak boleh negatif");
  if (stok < 0) errors.push("Stok tidak boleh negatif");
  
  if (stok > (awal + topup)) {
    errors.push(`Stok (${stok}) > Awal+Topup (${awal}+${topup})`);
  }
  
  return {
    valid: errors.length === 0,
    errors: errors
  };
}

function calculateTerjual(awal, topup, stok) {
  const parseNum = (val) => parseInt(String(val).replace(/[^\d-]/g, ''), 10) || 0;
  const a = parseNum(awal);
  const t = parseNum(topup);
  const s = parseNum(stok);
  
  if (a < 0 || t < 0 || s < 0) return 0;
  
  const terjual = (a + t) - s;
  return Math.max(0, terjual);
}

function resolveSheetName(name) {
  const n = String(name).toLowerCase().trim();
  if(n === 'm3') return 'toko'; 
  if(n === 'm3 sore') return 'toko sore'; 
  if(n.includes('jaya')) return 'jayacell'; 
  return name;
}

function response(success, msg, data = null, metadata = null) { 
  const result = { success: success, msg: msg };
  if (data !== null) result.data = data;
  if (metadata !== null) result._metadata = metadata;
  return result;
}

// ============================================================================
// OTHER FUNCTIONS (Copy dari kode existing Anda)
// ============================================================================

function loginUser(payload) {
  try {
    const emailInput = String(payload.email).toLowerCase().trim();
    const passInput = String(payload.password).trim();

    if (!emailInput || !passInput) return response(false, "Email dan Password wajib diisi.");

    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    const shValidasi = ss.getSheetByName("validasi");
    if (!shValidasi) return response(false, "Sheet validasi tidak ditemukan.");
    
    const dataVal = shValidasi.getDataRange().getValues();
    let user = null;

    for (let i = 1; i < dataVal.length; i++) {
      const emailSheet = String(dataVal[i][0]).toLowerCase().trim();
      const passSheet = String(dataVal[i][5]);
      const statusSheet = String(dataVal[i][4]).toLowerCase().trim();
      
      if (emailSheet === emailInput && passSheet === passInput) {
        if (statusSheet !== 'aktif') return response(false, "Akun Anda dinonaktifkan.");
        
        user = { 
          nama: dataVal[i][1], shift: dataVal[i][2], 
          konter: dataVal[i][3], email: emailInput 
        }; 
        break;
      }
    }

    if (!user) return response(false, "Email atau Password salah.");

    let target = { lat: null, long: null, radius: 50 };
    // Kolom konter_list saat ini hanya: konter (A), nama sheet (B), alamat (C), warna (D), kode_reseller (E)
    const sheetLoc = ss.getSheetByName("konter_list");
    if (sheetLoc) {
      const dataLoc = sheetLoc.getDataRange().getValues();
      const headers = dataLoc[0] ? dataLoc[0].map(h => String(h || '').trim().toLowerCase()) : [];
      const idxReseller = headers.indexOf('kode_reseller');
      for (let j = 1; j < dataLoc.length; j++) {
        if (String(dataLoc[j][0]).trim().toLowerCase() === String(user.konter).trim().toLowerCase()) {
          user.kodeReseller = (idxReseller >= 0 ? String(dataLoc[j][idxReseller] || '').trim() : String(dataLoc[j][4] || '').trim()).toUpperCase();
          break;
        }
      }
    }

    const sheetAbsen = ss.getSheetByName("data_absensi");
    let sudahMasuk = false;
    let jamMasuk = "-";
    if (sheetAbsen) {
      const dataAbsen = sheetAbsen.getDataRange().getValues();
      const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy");
      for (let k = dataAbsen.length - 1; k >= 1; k--) {
        let rowDate = dataAbsen[k][0];
        let isToday = false;
        if (rowDate instanceof Date) {
          isToday = Utilities.formatDate(rowDate, Session.getScriptTimeZone(), "dd/MM/yyyy") === todayStr;
        } else {
          isToday = String(rowDate).includes(todayStr);
        }
        
        if (String(dataAbsen[k][1]) === user.nama && isToday && String(dataAbsen[k][2]) === 'Masuk') {
          sudahMasuk = true;
          if (rowDate instanceof Date) {
            jamMasuk = Utilities.formatDate(rowDate, Session.getScriptTimeZone(), "HH:mm");
          } else {
            let match = String(rowDate).match(/(\d{2}:\d{2})/);
            jamMasuk = match ? match[1] : "-";
          }
          break;
        }
      }
    }

    return response(true, "Login Sukses", { user, target, status: { sudahMasuk, jamMasuk } });

  } catch (e) { 
    return response(false, "Error Login: " + e.toString()); 
  }
}

function simpanAbsensi(payload) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("data_absensi");
    if (!sheet) {
      sheet = ss.insertSheet("data_absensi");
      sheet.appendRow(["Waktu", "Nama", "Status", "Lokasi", "Link Foto", "Keterangan", "Lat", "Long"]);
    }

    let fotoUrl = "-";
    if (payload.fotoBase64 && CONFIG.FOTO_FOLDER_ID.length > 5) {
      try {
        const folder = DriveApp.getFolderById(CONFIG.FOTO_FOLDER_ID);
        const blob = Utilities.newBlob(
          Utilities.base64Decode(payload.fotoBase64.split(',')[1]),
          'image/png',
          `Absen_${payload.nama}_${Date.now()}.png`
        );
        const file = folder.createFile(blob);
        fotoUrl = file.getUrl();
      } catch (err) {
        Logger.log("Upload foto gagal: " + err);
      }
    }

    const timestamp = "'" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
    sheet.appendRow([timestamp, payload.nama, payload.jenis, payload.toko || "-", fotoUrl, payload.ket, "'" + payload.lat, "'" + payload.long]);

    return response(true, "Absensi Berhasil!");
  } catch (e) {
    return response(false, "Gagal Absen: " + e.toString());
  }
}

function gantiKataSandi(payload) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    const sheet = ss.getSheetByName("validasi");
    const data = sheet.getDataRange().getValues();
    const emailUser = payload.email.toLowerCase().trim();
    let rowIndex = -1;

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][0]).toLowerCase().trim() === emailUser) {
        if (String(data[i][5]) !== String(payload.sandiLama)) {
          return { success: false, msg: "Kata sandi lama salah!" };
        }
        rowIndex = i + 1;
        break;
      }
    }

    if (rowIndex === -1) return { success: false, msg: "User tidak ditemukan." };
    sheet.getRange(rowIndex, 6).setValue(payload.sandiBaru);
    return { success: true, msg: "Kata sandi berhasil diperbarui!" };
  } catch (e) {
    return { success: false, msg: "Error: " + e.toString() };
  }
}

function simpanLaporanSalah(data) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("log");
    if(!sheet) { 
      sheet = ss.insertSheet("log"); 
      sheet.appendRow(["timestamp", "email", "konter", "kategori", "produk", "komentarbaru", "status", "koreksi"]); 
    }
    
    const timestamp = "'" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
    
    const displayNama = (data.brand && data.brand !== '-' && data.brand.toLowerCase() !== 'umum' && data.brand.toLowerCase() !== 'aksesoris') 
      ? (String(data.brand).toLowerCase().trim() + "-" + data.nama) 
      : data.nama;

    sheet.appendRow([timestamp, data.user, data.toko, data.kategori, displayNama, `Lapor ${data.tipeMasalah}: ${data.nilaiBaru} (Sys:${data.nilaiLama})`, "Salah", false]);
    
    try { sheet.getRange(sheet.getLastRow(), 8).insertCheckboxes(); } catch(e){}

    const cleanTimestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
    const kategoriStr = data.kategori ? data.kategori + ' ' : '';
    const brandStr = (data.brand && data.brand !== '-') ? data.brand + ' | ' : '';
    const cleanProduk = data.brand && data.brand !== '-' ? String(data.nama).replace(new RegExp('^' + data.brand + '[- ]?', 'i'), '').trim() : data.nama;
    const textNotif = `🚨 *Laporan Salah (${data.toko})*\n\n` +
                      `*Waktu:* ${cleanTimestamp}\n` +
                      `*Produk:* ${kategoriStr}${brandStr}${cleanProduk}\n` +
                      `*Masalah:* Lapor ${data.tipeMasalah}\n` +
                      `*Koreksi:* ${data.nilaiBaru} (Sistem: ${data.nilaiLama})\n` +
                      `*Pelapor:* ${data.user}`;

    kirimNotifWA(textNotif);

    // ✅ Invalidate cache
    try {
      CacheService.getScriptCache().remove('REPORTED_' + resolveSheetName(data.toko));
      CacheService.getScriptCache().remove('STOK_' + resolveSheetName(data.toko));
    } catch(e){}

    return response(true, "Laporan Terkirim", null, { clientAction: "REFRESH_CACHE" });
  } catch(e) { 
    return response(false, e.toString()); 
  }
}

function editLaporanSalahMobile(data) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    const sheet = ss.getSheetByName("log");
    let row = parseInt(data.row);
    
    if (isNaN(row) || row < 1) {
      row = cariBarisLogOtomatis(sheet, data.toko, data.produk, data.brand);
      if (row === -1) return response(false, "Laporan tidak ditemukan");
    }

    sheet.getRange(row, 6).setValue(`Lapor ${data.tipeMasalah}: ${data.nilaiBaru} (Sys:${data.nilaiLama})`);
    
    const cleanTimestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
    const kategoriStr = data.kategori ? data.kategori + ' ' : '';
    const brandStr = (data.brand && data.brand !== '-') ? data.brand + ' | ' : '';
    const cleanProduk = data.brand && data.brand !== '-' ? String(data.produk).replace(new RegExp('^' + data.brand + '[- ]?', 'i'), '').trim() : data.produk;
    const textNotif = `✏️ *Laporan Diedit (${data.toko})*\n\n` +
                      `*Waktu:* ${cleanTimestamp}\n` +
                      `*Produk:* ${kategoriStr}${brandStr}${cleanProduk}\n` +
                      `*Koreksi Baru:* ${data.nilaiBaru} (Sys: ${data.nilaiLama})\n` +
                      `*Editor:* ${data.user}`;
    kirimNotifWA(textNotif);

    try {
      CacheService.getScriptCache().remove('REPORTED_' + resolveSheetName(data.toko));
      CacheService.getScriptCache().remove('STOK_' + resolveSheetName(data.toko));
    } catch(e){}
    return response(true, "Laporan diupdate", null, { clientAction: "REFRESH_CACHE" });
  } catch(e) { 
    const timer = new ExecutionTimer(8000);
    timer.logError("editLaporanSalahMobile", e.toString());
    return response(false, e.toString()); 
  }
}

function hapusLaporanSalahMobile(data) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    const sheet = ss.getSheetByName("log");
    let row = parseInt(data.row);

    if (isNaN(row) || row < 1) {
      row = cariBarisLogOtomatis(sheet, data.toko, data.produk, data.brand);
      if (row === -1) return response(false, "Laporan tidak ditemukan");
    }

    sheet.deleteRow(row);
    
    const cleanTimestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm:ss");
    const kategoriStr = data.kategori ? data.kategori + ' ' : '';
    const brandStr = (data.brand && data.brand !== '-') ? data.brand + ' | ' : '';
    const cleanProduk = data.brand && data.brand !== '-' ? String(data.produk).replace(new RegExp('^' + data.brand + '[- ]?', 'i'), '').trim() : data.produk;
    const textNotif = `🗑️ *Laporan Dihapus (${data.toko})*\n\n` +
                      `*Waktu:* ${cleanTimestamp}\n` +
                      `*Produk:* ${kategoriStr}${brandStr}${cleanProduk}\n` +
                      `*Penghapus:* ${data.user}`;
    kirimNotifWA(textNotif);

    try {
      CacheService.getScriptCache().remove('REPORTED_' + resolveSheetName(data.toko));
      CacheService.getScriptCache().remove('STOK_' + resolveSheetName(data.toko));
    } catch(e){}
    return response(true, "Laporan dihapus", null, { clientAction: "REFRESH_CACHE" });
  } catch(e) { 
    const timer = new ExecutionTimer(8000);
    timer.logError("hapusLaporanSalahMobile", e.toString());
    return response(false, e.toString()); 
  }
}

function cariBarisLogOtomatis(sheet, toko, produk, brand) {
  if (!toko || !produk) return -1;
  
  const dataLog = sheet.getDataRange().getValues();
  const targetToko = String(toko).toLowerCase().trim();
  const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy");

  const namaBersih = String(produk).toLowerCase().replace(/\s+/g, " ").trim();
  const brandBersih = String(brand || "").toLowerCase().trim();
  const hasBrand = brandBersih && brandBersih !== "-" && brandBersih !== "umum" && brandBersih !== "aksesoris";
  const targetDenganBrand = hasBrand ? `${brandBersih}-${namaBersih}`.replace(/\s*-\s*/g, "-") : namaBersih;
  
  for (let i = dataLog.length - 1; i >= 1; i--) {
    const rowData = dataLog[i];
    if (!rowData[0]) continue;
    
    if (String(rowData[6]).toLowerCase().trim() !== 'salah' || rowData[7] !== false) continue;
    
    const logToko = String(rowData[2]).toLowerCase().trim();
    if (logToko !== targetToko) continue;
    
    let isToday = false;
    let logDate = rowData[0];
    if (!(logDate instanceof Date)) logDate = new Date(logDate);
    if (!isNaN(logDate.getTime())) {
      isToday = (Utilities.formatDate(logDate, Session.getScriptTimeZone(), "dd/MM/yyyy") === todayStr);
    } else {
      isToday = String(rowData[0]).includes(todayStr);
    }
    
    if (!isToday) continue;
    
    const logProduk = String(rowData[4]).toLowerCase().replace(/\s+/g, " ").replace(/\s*-\s*/g, "-").trim();
    
    if (logProduk === targetDenganBrand || logProduk === namaBersih) {
      return i + 1;
    }
  }
  return -1;
}

function tambahPengeluaranMobile(data) {
  const timer = new ExecutionTimer(5000) // 5 sec timeout untuk fungsi ini
  
  try {
    // ========== VALIDATION ==========
    
    if (!data) {
      return response(false, "Data pengeluaran tidak diterima")
    }
    
    const toko = String(data.toko || "").trim().toLowerCase()
    if (!toko) {
      return response(false, "Nama toko harus diisi")
    }
    
    const nominal = parseInt(String(data.nominal || "").replace(/[^0-9-]/g, '')) || 0
    if (nominal === 0) {
      return response(false, "Nominal pengeluaran harus lebih dari 0")
    }
    
    const ket = String(data.ket || "").trim()
    if (!ket || ket.length === 0) {
      return response(false, "Keterangan pengeluaran harus diisi")
    }
    
    if (ket.length > 100) {
      return response(false, "Keterangan terlalu panjang (max 100 karakter)")
    }

    // ========== GET SHEET ==========
    
    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID)
    if (!ss) {
      return response(false, "Spreadsheet tidak ditemukan")
    }
    
    const sheetName = resolveSheetName(toko)
    const sheet = ss.getSheetByName(sheetName)
    
    if (!sheet) {
      return response(false, `Sheet '${sheetName}' tidak ditemukan untuk toko '${toko}'`)
    }

    // ========== FIND AVAILABLE SLOT ==========
    
    // Pengeluaran disimpan di column N (14) dengan range N15:N28 (14 baris)
    const range = sheet.getRange("N15:N28")
    const values = range.getValues()
    
    let availableRow = -1
    let usedCount = 0
    
    for (let i = 0; i < values.length; i++) {
      const cellValue = values[i][0]
      
      // Check if cell empty or zero
      const isEmpty = (cellValue === "" || cellValue === null || cellValue === 0)
      
      if (isEmpty && availableRow === -1) {
        availableRow = 15 + i // row number (1-indexed)
      }
      
      if (!isEmpty) {
        usedCount++
      }
    }
    
    if (availableRow === -1) {
      // Semua slot penuh
      return response(false, `Pengeluaran penuh (${usedCount}/14 slot terpakai). Hapus yang lama terlebih dahulu.`)
    }

    // ========== SAVE TO SHEET ==========
    
    Logger.log(`📝 [${sheetName}] Saving expense at row ${availableRow}: "${ket}" = ${nominal}`)
    
    // Column mapping:
    // N = Column 14 (nominal)
    // R = Column 18 (keterangan)
    sheet.getRange(availableRow, 14).setValue(nominal)
    sheet.getRange(availableRow, 18).setValue(ket)
    
    // Optional: Add timestamp (Column O = 15)
    const timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm")
    sheet.getRange(availableRow, 15).setValue(timestamp)

    // ========== INVALIDATE CACHE ==========
    
    const cache = CacheService.getScriptCache()
    cache.remove('STOK_' + sheetName)
    cache.remove('dash_sum_' + sheetName)
    
    Logger.log(`✅ Cache invalidated for ${sheetName}`)

    // ========== RETURN SUCCESS ==========
    
    timer.logMetric("tambahPengeluaranMobile")
    
    return response(
      true,
      `Pengeluaran berhasil disimpan (${usedCount + 1}/14)`,
      {
        row: availableRow,
        nominal: nominal,
        ket: ket,
        slotUsed: usedCount + 1,
        slotTotal: 14
      },
      {
        cached: false,
        clientAction: "REFRESH_CACHE"
      }
    )

  } catch (e) {
    Logger.log(`❌ Error in tambahPengeluaranMobile: ${e.toString()}`)
    timer.logMetric("tambahPengeluaranMobile_ERROR")
    return response(false, `System Error: ${e.toString()}`)
  }
}

function batchTambahPengeluaranMobile(data) {
  const timer = new ExecutionTimer(8000);
  try {
    if (!data || !data.expenses || data.expenses.length === 0) {
      return response(false, "Tidak ada data pengeluaran");
    }
    const toko = String(data.toko || "").trim().toLowerCase();
    const sheetName = resolveSheetName(toko);
    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID);
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) return response(false, "Sheet tidak ditemukan");

    const range = sheet.getRange("N15:N28");
    const values = range.getValues();
    let availableRows = [];
    
    for (let i = 0; i < values.length; i++) {
      const cellValue = values[i][0];
      if (cellValue === "" || cellValue === null || cellValue === 0) {
        availableRows.push(15 + i);
      }
    }

    if (availableRows.length < data.expenses.length) {
      return response(false, `Slot pengeluaran tidak cukup. Tersisa ${availableRows.length} slot.`);
    }

    // Get range for batch update: N15:R28 (Row 15-28, Col 14-18)
    const updateRange = sheet.getRange("N15:R28");
    const updateValues = updateRange.getValues(); // 14 rows, 5 cols
    const timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
    
    let updated = 0;
    data.expenses.forEach(exp => {
      const rowIdx = availableRows.shift() - 15; // 0 to 13
      const nominal = parseInt(String(exp.nominal).replace(/[^0-9-]/g, '')) || 0;
      const ket = String(exp.ket || "").trim();
      
      updateValues[rowIdx][0] = nominal; // N
      updateValues[rowIdx][1] = timestamp; // O
      updateValues[rowIdx][4] = ket; // R
      updated++;
    });

    updateRange.setValues(updateValues);

    const cache = CacheService.getScriptCache();
    cache.remove('STOK_' + sheetName);
    cache.remove('dash_sum_' + sheetName);

    timer.logMetric("batchTambahPengeluaranMobile");
    return response(true, `${updated} Pengeluaran berhasil disimpan`, null, { clientAction: "REFRESH_CACHE" });
  } catch (e) {
    timer.logError("batchTambahPengeluaranMobile", e.toString());
    return response(false, "System Error: " + e.toString());
  }
}

function hapusPengeluaranMobile(data) {
  const timer = new ExecutionTimer(5000)
  
  try {
    if (!data || !data.row || !data.toko) {
      return response(false, "Data tidak lengkap")
    }
    
    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID)
    const sheetName = resolveSheetName(data.toko)
    const sheet = ss.getSheetByName(sheetName)
    
    if (!sheet) {
      return response(false, `Sheet '${sheetName}' tidak ditemukan`)
    }
    
    Logger.log(`🗑️ [${sheetName}] Deleting expense at row ${data.row}`)
    
    // Clear cells
    sheet.getRange(data.row, 14).clearContent()  // Column N (nominal)
    sheet.getRange(data.row, 15).clearContent()  // Column O (timestamp)
    sheet.getRange(data.row, 18).clearContent()  // Column R (keterangan)
    
    // Invalidate cache
    const cache = CacheService.getScriptCache()
    cache.remove('STOK_' + sheetName)
    cache.remove('dash_sum_' + sheetName)
    
    timer.logMetric("hapusPengeluaranMobile")
    
    return response(
      true,
      "Pengeluaran berhasil dihapus",
      null,
      { clientAction: "REFRESH_CACHE" }
    )
    
  } catch (e) {
    timer.logError("hapusPengeluaranMobile", e.toString());
    return response(false, `Error: ${e.toString()}`);
  }
}

function editPengeluaranMobileOptimized(data) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.STOK_ID);
    const sheetName = resolveSheetName(data.toko);
    const sheet = ss.getSheetByName(sheetName);
    
    sheet.getRange(data.row, 14).setValue(data.nominal);
    sheet.getRange(data.row, 18).setValue(data.ket);
    SpreadsheetApp.flush();
    
    try {
      CacheService.getScriptCache().remove('STOK_' + sheetName);
      CacheService.getScriptCache().remove('dash_sum_' + sheetName);
    } catch (e) {
      Logger.log("Gagal invalidate cache: " + e.toString());
    }
    
    return response(true, "Pengeluaran Diupdate", null, { clientAction: "REFRESH_CACHE" });
  } catch(e) { 
    const timer = new ExecutionTimer(8000);
    timer.logError("editPengeluaranMobileOptimized", e.toString());
    return response(false, e.toString()); 
  }
}

// ============================================================================
// ANALISIS STOK MINGGUAN (SNAPSHOT)
// ============================================================================

function kirimNotifWA(pesan) {
  if (CONFIG.FONNTE_TOKEN && CONFIG.FONNTE_TARGET) {
    try {
      const responseFonnte = UrlFetchApp.fetch('https://api.fonnte.com/send', {
        method: 'post',
        headers: { 'Authorization': CONFIG.FONNTE_TOKEN },
        payload: { target: CONFIG.FONNTE_TARGET, message: pesan },
        muteHttpExceptions: true
      });
      Logger.log("Fonnte Response: " + responseFonnte.getContentText());
    } catch(err) {
      Logger.log("Fonnte Error: " + err.toString());
    }
  }
}

/**
 * Rekam snapshot data "Terjual" harian untuk setiap barang per toko.
 * Disimpan di sheet 'analisis_mingguan' dengan format:
 * [Tanggal, Toko, Kategori, Brand, Produk, Terjual, Stok Akhir]
 */
function rekamSnapshotHarian() {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("analisis_mingguan");
    
    if (!sheet) {
      sheet = ss.insertSheet("analisis_mingguan");
      sheet.appendRow(["Tanggal", "Toko", "Kategori", "Brand", "Produk", "Terjual", "StokAkhir"]);
    }
    
    // Format timestamp untuk snapshot hari ini
    const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    
    const tokoList = ["toko", "toko sore", "jayacell", "m1", "m1 sore", "m2", "m2 sore", "m4"];
    let allSnapshotData = [];
    
    for (const toko of tokoList) {
      // Panggil fungsi pembacaan data yang sama dengan mobile
      const resStok = getStokMobileOptimized(toko, true);
      
      if (resStok && resStok.success && resStok.data) {
        resStok.data.forEach(item => {
          if (item.tipe === 'barang' || item.tipe === 'saldo') {
            const terjual = calculateTerjual(item.awal, item.topup, item.stok);
            const stokAkhir = parseInt(String(item.stok || '0').replace(/[^\d-]/g, ''), 10) || 0;
            
            // Kumpulkan baris snapshot jika ada stok atau ada yang terjual
            if (stokAkhir > 0 || terjual > 0) {
              allSnapshotData.push([
                today, 
                toko, 
                item.kategori || "-", 
                item.brand || "-", 
                item.nama || "-", 
                terjual, 
                stokAkhir
              ]);
            }
          }
        });
      }
    }
    
    if (allSnapshotData.length > 0) {
      // Simpan menggunakan batch operation agar lebih cepat
      sheet.getRange(sheet.getLastRow() + 1, 1, allSnapshotData.length, 7).setValues(allSnapshotData);
      Logger.log(`✅ Snapshot Harian Tersimpan: ${allSnapshotData.length} baris.`);
    }
    
    // Jalankan pembersihan setelah menyimpan snapshot
    hapusSnapshotLama();
    
  } catch (err) {
    Logger.log("Error rekamSnapshotHarian: " + err.toString());
  }
}

/**
 * Hapus data snapshot yang usianya lebih dari 7 hari
 */
function hapusSnapshotLama() {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("analisis_mingguan");
    if (!sheet) return;
    
    // Batas mundur 7 hari
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 7);
    cutoffDate.setHours(0, 0, 0, 0);
    
    const data = sheet.getDataRange().getValues();
    const rowsToDelete = [];
    
    // Dari bawah ke atas
    for (let i = data.length - 1; i >= 1; i--) {
      let rowDate = new Date(data[i][0]);
      if (!isNaN(rowDate.getTime()) && rowDate < cutoffDate) {
        rowsToDelete.push(i + 1);
      }
    }
    
    for (let i = 0; i < rowsToDelete.length; i++) {
      sheet.deleteRow(rowsToDelete[i]);
    }
    
    Logger.log(`✅ Snapshot Lama Dihapus: ${rowsToDelete.length} baris.`);
  } catch (err) {
    Logger.log("Error hapusSnapshotLama: " + err.toString());
  }
}

function getInfoPusat() {
  try {
    const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
    const sheetInfo = ssDb.getSheetByName("info_pusat");
    let runningText = "Selamat Bekerja, Semangat!";
    
    if(sheetInfo) {
       const dataInfo = sheetInfo.getDataRange().getValues();
       let messages = [];
       for(let i=1; i<dataInfo.length; i++) {
          // Asumsi centang aktif ada di kolom C (index 2), pesan di kolom B (index 1)
          if(dataInfo[i][2] === true) { messages.push(dataInfo[i][1]); }
       }
       if(messages.length > 0) { runningText = messages.join("   ◉   "); }
    }
    return response(true, "OK", { info: runningText });
  } catch(e) { 
    return response(false, e.toString()); 
  }
}

/**
 * Mengambil rata-rata penjualan 7 hari terakhir dari analisis_mingguan
 * Parameter opsional 'toko'
 */
function getAnalisisMingguan(tokoTarget) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    const sheet = ss.getSheetByName("analisis_mingguan");
    if (!sheet) return response(false, "Data analisis belum tersedia.");
    
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return response(true, "Data kosong", []);
    
    // [Tanggal, Toko, Kategori, Brand, Produk, Terjual, StokAkhir]
    const summary = {};
    const target = resolveSheetName(String(tokoTarget || "").toLowerCase().trim());
    
    for (let i = 1; i < data.length; i++) {
      const rowToko = String(data[i][1]).toLowerCase().trim();
      // Bandingkan juga dengan resolveSheetName agar konsisten
      if (target && resolveSheetName(rowToko) !== target) continue;
      
      const kategori = data[i][2];
      const brand = data[i][3];
      const nama = data[i][4];
      const produkKey = `${kategori}_${brand}_${nama}`; // Gunakan kombinasi sebagai key
      const terjual = parseInt(data[i][5]) || 0;
      
      if (!summary[produkKey]) {
        summary[produkKey] = {
          kategori: kategori,
          brand: brand,
          nama: nama,
          totalTerjual: 0,
          hariTerekam: 0,
          minTerjual: Infinity,
          maxTerjual: -Infinity
        };
      }
      
      summary[produkKey].totalTerjual += terjual;
      summary[produkKey].hariTerekam += 1;
      if (terjual < summary[produkKey].minTerjual) summary[produkKey].minTerjual = terjual;
      if (terjual > summary[produkKey].maxTerjual) summary[produkKey].maxTerjual = terjual;
    }
    
    // Format response jadi array dan hitung rata-rata
    const results = Object.keys(summary).map(key => {
      const item = summary[key];
      const rataRata = item.hariTerekam > 0 ? Math.round(item.totalTerjual / item.hariTerekam) : 0;
      return {
        ...item,
        rataRata: rataRata,
        minTerjual: item.minTerjual === Infinity ? 0 : item.minTerjual,
        maxTerjual: item.maxTerjual === -Infinity ? 0 : item.maxTerjual
      };
    });
    
    return response(true, "Data Analisis Loaded", results);
    
  } catch (err) {
    return response(false, err.toString());
  }
}


/**
 * Setup Trigger Harian untuk rekamSnapshotHarian
 * Jalankan 1x secara manual: setupSnapshotTrigger()
 */
function setupSnapshotTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(trigger => {
    if (trigger.getHandlerFunction() === "rekamSnapshotHarian") {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  
  // Set trigger tiap jam 23.00 - 24.00 (Tengah malam)
  ScriptApp.newTrigger("rekamSnapshotHarian")
    .timeBased()
    .everyDays(1)
    .atHour(23)
    .create();
    
  Logger.log("✅ Trigger snapshot harian berhasil di-setup (pukul 23.00-24.00).");
}
/**
 * Jalankan fungsi ini SEKALI SECARA MANUAL dari editor Apps Script 
 * untuk memberikan izin (Authorization) ke layanan external (Fonnte API).
 */
function tesKoneksiFonnte() {
  if (!CONFIG.FONNTE_TOKEN) {
    Logger.log("Token Fonnte belum diisi di CONFIG.");
    return;
  }
  try {
    const res = UrlFetchApp.fetch('https://api.fonnte.com/send', {
      method: 'post',
      headers: { 'Authorization': CONFIG.FONNTE_TOKEN },
      payload: { target: CONFIG.FONNTE_TARGET, message: "Tes koneksi sistem berhasil." },
      muteHttpExceptions: true
    });
    Logger.log("Hasil tes koneksi: " + res.getContentText());
  } catch (err) {
    Logger.log("Error tes koneksi: " + err.toString());
  }
}

function hapusLogLama() {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.DB_ID);
    let sheet = ss.getSheetByName("log");
    if (!sheet) return;
    
    const cutoffDate = new Date();
    // 3 hari terakhir (hari ini, kemarin, lusa) = batas H-2
    cutoffDate.setDate(cutoffDate.getDate() - 2);
    cutoffDate.setHours(0, 0, 0, 0);
    
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return; // Hanya ada header atau kosong
    
    const rowsToKeep = [data[0]]; // Simpan header
    let deletedCount = 0;
    
    for (let i = 1; i < data.length; i++) {
      let dateStr = String(data[i][0]).replace(/^'/, '').trim(); 
      let rowDate;
      
      if (dateStr.includes('/')) {
        let parts = dateStr.split(' ');
        let dateParts = parts[0].split('/');
        let timeParts = parts[1] ? parts[1].split(':') : ['0', '0', '0'];
        
        if (dateParts.length === 3) {
           let day = parseInt(dateParts[0], 10);
           let month = parseInt(dateParts[1], 10) - 1;
           let year = parseInt(dateParts[2], 10);
           
           let hh = parseInt(timeParts[0] || '0', 10);
           let mm = parseInt(timeParts[1] || '0', 10);
           let ss = parseInt(timeParts[2] || '0', 10);
           
           rowDate = new Date(year, month, day, hh, mm, ss);
        } else {
           rowDate = new Date(dateStr);
        }
      } else {
        rowDate = new Date(data[i][0]);
      }
      
      // Jika tanggal valid dan kurang dari cutoffDate (sudah kadaluarsa)
      if (!isNaN(rowDate.getTime()) && rowDate < cutoffDate) {
        deletedCount++;
      } else {
        // Jika masih baru (atau gagal diurai), tetap simpan
        rowsToKeep.push(data[i]);
      }
    }
    
    // Jika ada yang perlu dihapus, timpa ulang isi sheet-nya
    if (deletedCount > 0) {
      sheet.getDataRange().clearContent();
      sheet.getRange(1, 1, rowsToKeep.length, rowsToKeep[0].length).setValues(rowsToKeep);
      Logger.log(`✅ Log Lama Dihapus: ${deletedCount} baris. (Tersisa: ${rowsToKeep.length - 1} baris log)`);
    } else {
      Logger.log(`✅ Tidak ada log lama yang perlu dihapus.`);
    }
    
  } catch (err) {
    Logger.log("Error hapusLogLama: " + err.toString());
  }
}

// ============================================================================
// FIREBASE MIGRATION - MOBILECELL
// Google Sheets → Firestore
//
// SUMBER:
// 1. validasi
// 2. konter_list
// 3. Sheet toko:
//    - Perdana  : row 3-45
//    - Voucher  : row 49-130
//    - Aksesoris: row 136-307
//
// CATATAN:
// - TIDAK mengubah Google Sheets.
// - TIDAK menghapus data Firestore.
// - Password validasi TIDAK dimigrasikan.
// - Menggunakan Firestore REST API + OAuth token Google.
// - Data dikirim dalam batch.
// ============================================================================

const FIREBASE_CONFIG = {
  PROJECT_ID: 'mobilecell-operasional',
  DATABASE_ID: '(default)',

  // Gunakan 450 agar tidak terlalu dekat dengan batas batch.
  BATCH_SIZE: 450,

  // true = dokumen yang sudah ada TIDAK ditimpa.
  CREATE_ONLY: true
};


// ============================================================================
// MENU MIGRASI
// ============================================================================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🔥 Firebase Migration')
    .addItem('Migrasikan Semua Data', 'migrateSheetToFirebase')
    .addItem('Cek Konfigurasi Firebase', 'testFirebaseConnection')
    .addToUi();
}


// ============================================================================
// FUNGSI UTAMA
// ============================================================================

function migrateSheetToFirebase() {

  const startedAt = new Date();

  Logger.log('============================================================');
  Logger.log('🔥 MOBILECELL FIREBASE MIGRATION');
  Logger.log('============================================================');

  try {

    validateFirebaseConfig();

    const ssAdmin = SpreadsheetApp.openById(CONFIG.DB_ID);
    const ssStok = SpreadsheetApp.openById(CONFIG.STOK_ID);

    const writes = [];

    let summary = {
      stores: 0,
      users: 0,
      products: 0,
      stocks: 0,
      skipped: 0,
      errors: 0
    };


    // ========================================================================
    // 1. MIGRASI KONTER
    // ========================================================================

    Logger.log('');
    Logger.log('📍 [1/4] Membaca konter_list...');

    const storeResult = collectStores(ssAdmin);

    storeResult.documents.forEach(doc => {
      writes.push(doc);
      summary.stores++;
    });

    Logger.log(
      '   Ditemukan: ' + storeResult.documents.length + ' konter'
    );


    // ========================================================================
    // 2. MIGRASI USER
    // ========================================================================

    Logger.log('');
    Logger.log('👤 [2/4] Membaca validasi...');

    const userResult = collectUsers(ssAdmin);

    userResult.documents.forEach(doc => {
      writes.push(doc);
      summary.users++;
    });

    Logger.log(
      '   Ditemukan: ' + userResult.documents.length + ' user'
    );


    // ========================================================================
    // 3. MIGRASI PRODUK + STOK
    // ========================================================================

    Logger.log('');
    Logger.log('📦 [3/4] Membaca stok toko...');

    const stockResult = collectProductsAndStocks(
      ssAdmin,
      ssStok
    );

    stockResult.documents.forEach(doc => {
      writes.push(doc);

      if (doc.collection === 'products') {
        summary.products++;
      }

      if (doc.collection === 'stocks') {
        summary.stocks++;
      }
    });

    Logger.log(
      '   Produk: ' + stockResult.productCount
    );

    Logger.log(
      '   Stok: ' + stockResult.stockCount
    );


    // ========================================================================
    // 4. KIRIM KE FIRESTORE
    // ========================================================================

    Logger.log('');
    Logger.log('☁️ [4/4] Mengirim data ke Firestore...');

    const uploadResult = firestoreCommitDocuments(
      writes,
      FIREBASE_CONFIG.CREATE_ONLY
    );

    summary.skipped = uploadResult.skipped;
    summary.errors = uploadResult.errors;


    // ========================================================================
    // HASIL
    // ========================================================================

    const elapsed =
      ((new Date()).getTime() - startedAt.getTime()) / 1000;

    Logger.log('');
    Logger.log('============================================================');
    Logger.log('✅ MIGRASI SELESAI');
    Logger.log('============================================================');

    Logger.log('Stores   : ' + summary.stores);
    Logger.log('Users    : ' + summary.users);
    Logger.log('Products : ' + summary.products);
    Logger.log('Stocks   : ' + summary.stocks);
    Logger.log('Skipped  : ' + summary.skipped);
    Logger.log('Errors   : ' + summary.errors);
    Logger.log('Waktu    : ' + elapsed.toFixed(2) + ' detik');
    Logger.log('============================================================');

    SpreadsheetApp.getUi().alert(
      'Migrasi Firebase selesai.\n\n' +
      'Stores   : ' + summary.stores + '\n' +
      'Users    : ' + summary.users + '\n' +
      'Products : ' + summary.products + '\n' +
      'Stocks   : ' + summary.stocks + '\n' +
      'Skipped  : ' + summary.skipped + '\n' +
      'Errors   : ' + summary.errors + '\n\n' +
      'Waktu: ' + elapsed.toFixed(2) + ' detik'
    );

    return summary;

  } catch (err) {

    Logger.log(
      '❌ MIGRASI GAGAL: ' + err.toString()
    );

    SpreadsheetApp.getUi().alert(
      'Migrasi Firebase gagal:\n\n' +
      err.toString()
    );

    throw err;
  }
}


// ============================================================================
// VALIDASI CONFIG
// ============================================================================

function validateFirebaseConfig() {

  if (
    !FIREBASE_CONFIG.PROJECT_ID ||
    FIREBASE_CONFIG.PROJECT_ID ===
    'GANTI_DENGAN_FIREBASE_PROJECT_ID'
  ) {
    throw new Error(
      'FIREBASE_CONFIG.PROJECT_ID belum diisi.'
    );
  }

  if (!FIREBASE_CONFIG.DATABASE_ID) {
    throw new Error(
      'FIREBASE_CONFIG.DATABASE_ID belum diisi.'
    );
  }
}


// ============================================================================
// 1. COLLECT STORES
// ============================================================================

function collectStores(ssAdmin) {

  const sheet = ssAdmin.getSheetByName('konter_list');

  if (!sheet) {
    throw new Error(
      "Sheet 'konter_list' tidak ditemukan."
    );
  }

  const data = sheet
    .getDataRange()
    .getDisplayValues();

  const documents = [];
  const seen = {};

  // Header dilewati
  for (let i = 1; i < data.length; i++) {

    const row = data[i];

    const konter = cleanString(row[0]);
    const namaSheet = cleanString(row[1]);
    const alamat = cleanString(row[2]);
    const warna = cleanString(row[3]);

    if (!konter) continue;

    const storeId = makeSafeId(konter);

    if (seen[storeId]) {
      continue;
    }

    seen[storeId] = true;

    documents.push({
      collection: 'stores',
      documentId: storeId,

      fields: {
        nama: stringValue(konter),
        kode: stringValue(storeId),
        namaSheet: stringValue(namaSheet),
        alamat: stringValue(alamat),
        warna: stringValue(warna),
        status: stringValue('aktif'),

        source: stringValue('google_sheets'),
        sourceSheet: stringValue('konter_list'),

        migratedAt: timestampValue(new Date())
      }
    });
  }

  return {
    documents: documents
  };
}


// ============================================================================
// 2. COLLECT USERS
// ============================================================================

function collectUsers(ssAdmin) {

  const sheet = ssAdmin.getSheetByName('validasi');

  if (!sheet) {
    throw new Error(
      "Sheet 'validasi' tidak ditemukan."
    );
  }

  const data = sheet
    .getDataRange()
    .getDisplayValues();

  const documents = [];
  const seen = {};

  // validasi:
  // A = email
  // B = nama
  // C = shift
  // D = konter
  // E = status
  // F = password
  //
  // PASSWORD SENGAJA TIDAK DIMIGRASIKAN.

  for (let i = 1; i < data.length; i++) {

    const row = data[i];

    const email = cleanString(row[0]);

    if (!email) continue;

    const emailLower =
      email.toLowerCase();

    const userId =
      makeSafeId(emailLower);

    if (seen[userId]) {
      continue;
    }

    seen[userId] = true;

    const nama = cleanString(row[1]);
    const shift = cleanString(row[2]);
    const konter = cleanString(row[3]);
    const status = cleanString(row[4]);

    documents.push({

      collection: 'users',

      documentId: userId,

      fields: {

        email: stringValue(emailLower),

        nama: stringValue(nama),

        shift: stringValue(
          shift || ''
        ),

        storeId: stringValue(
          makeSafeId(konter)
        ),

        status: stringValue(
          status || 'tidak aktif'
        ),

        role: stringValue(
          'kasir'
        ),

        source: stringValue(
          'google_sheets'
        ),

        sourceSheet: stringValue(
          'validasi'
        ),

        migratedAt:
          timestampValue(new Date())
      }
    });
  }

  return {
    documents: documents
  };
}


// ============================================================================
// 3. COLLECT PRODUCTS + STOCKS
// ============================================================================

function collectProductsAndStocks(
  ssAdmin,
  ssStok
) {

  const documents = [];

  const productMap = {};

  const stockDocuments = [];

  // --------------------------------------------------------------------------
  // Ambil daftar toko dari konter_list
  // --------------------------------------------------------------------------

  const sheetKonter =
    ssAdmin.getSheetByName('konter_list');

  if (!sheetKonter) {
    throw new Error(
      "Sheet 'konter_list' tidak ditemukan."
    );
  }

  const konterData =
    sheetKonter
      .getDataRange()
      .getDisplayValues();

  const storeSheets = [];
  const seenSheets = {};

  for (let i = 1; i < konterData.length; i++) {

    const row = konterData[i];

    const konter =
      cleanString(row[0]);

    const namaSheet =
      cleanString(row[1]);

    if (!namaSheet) continue;

    const key =
      namaSheet.toLowerCase();

    if (seenSheets[key]) continue;

    seenSheets[key] = true;

    storeSheets.push({
      konter: konter,
      namaSheet: namaSheet,
      storeId: makeSafeId(
        konter || namaSheet
      )
    });
  }


  // --------------------------------------------------------------------------
  // Baca setiap sheet toko
  // --------------------------------------------------------------------------

  for (let s = 0; s < storeSheets.length; s++) {

    const store = storeSheets[s];

    Logger.log(
      '   → membaca: ' +
      store.namaSheet
    );

    const sheet =
      ssStok.getSheetByName(
        store.namaSheet
      );

    if (!sheet) {

      Logger.log(
        '   ⚠️ Sheet tidak ditemukan: ' +
        store.namaSheet
      );

      continue;
    }


    // Sesuai getStokMobileOptimized():
    // A1:S307
    const allData =
      sheet
        .getRange('A1:S307')
        .getDisplayValues();

    // B:I
    const rawValues =
      allData
        .slice(2, 307)
        .map(row => row.slice(1, 9));


    // ========================================================================
    // PERDANA
    // Row 3-45
    // ========================================================================

    let curBrand = 'Perdana';

    rawValues
      .slice(0, 43)
      .forEach(function(row, index) {

        if (
          row[0] &&
          row[0] !== '-'
        ) {
          curBrand = row[0];
        }

        if (
          row[1] &&
          row[1] !== '#N/A'
        ) {

          addProductStock(
            productMap,
            stockDocuments,

            store,

            'Perdana',
            curBrand,

            row[1],
            row[2],
            row[3],
            row[4],
            row[6],

            index + 3
          );
        }
      });


    // ========================================================================
    // VOUCHER
    // Row 49-130
    // ========================================================================

    rawValues
      .slice(46, 128)
      .forEach(function(row, index) {

        const realIndex =
          index + 46;

        if (
          row[0] &&
          row[0] !== '-'
        ) {
          curBrand = row[0];
        }

        if (
          row[1] &&
          row[1] !== '#N/A'
        ) {

          addProductStock(
            productMap,
            stockDocuments,

            store,

            'Voucher',
            curBrand,

            row[1],
            row[2],
            row[3],
            row[4],
            row[6],

            realIndex + 3
          );
        }
      });


    // ========================================================================
    // AKSESORIS / ACC
    // Row 136-307
    // ========================================================================

    let curAccBrand = '-';

    const validAccBrands = [
      'KABEL DATA TOPLES',
      'OTG',
      'KEPALA CHARGER',
      'EARPHONE',
      'MMC',
      'FLASH DISK',
      'TRAVEL CHARGER',
      'POWERBANK'
    ];

    rawValues
      .slice(133, 305)
      .forEach(function(row, index) {

        const realIndex =
          index + 133;

        if (
          row[0] &&
          row[0] !== '#N/A' &&
          row[0] !== '-'
        ) {

          const colB =
            String(row[0]).trim();

          const colBUpper =
            colB.toUpperCase();

          const matchedBrand =
            validAccBrands.find(
              function(brand) {
                return colBUpper.includes(
                  brand
                );
              }
            );

          if (matchedBrand) {

            curAccBrand =
              matchedBrand;

            const stokAwal =
              String(row[2] || '')
                .trim();

            const harga =
              String(row[6] || '')
                .trim();

            // Header kategori murni
            if (
              stokAwal === '' &&
              harga === ''
            ) {
              return;
            }
          }

          addProductStock(
            productMap,
            stockDocuments,

            store,

            'Aksesoris',
            curAccBrand,

            colB,
            row[2],
            row[3],
            row[4],
            row[6],

            realIndex + 3
          );
        }
      });
  }


  // --------------------------------------------------------------------------
  // Products
  // --------------------------------------------------------------------------

  Object.keys(productMap)
    .forEach(function(productId) {

      const p =
        productMap[productId];

      documents.push({
        collection: 'products',
        documentId: productId,

        fields: {

          kode: stringValue(
            p.kode
          ),

          nama: stringValue(
            p.nama
          ),

          kategori: stringValue(
            p.kategori
          ),

          brand: stringValue(
            p.brand
          ),

          source: stringValue(
            'google_sheets'
          ),

          migratedAt:
            timestampValue(new Date())
        }
      });
    });


  // --------------------------------------------------------------------------
  // Stocks
  // --------------------------------------------------------------------------

  stockDocuments
    .forEach(function(stock) {

      documents.push({
        collection: 'stocks',
        documentId: stock.documentId,

        fields: {

          storeId: stringValue(
            stock.storeId
          ),

          productId: stringValue(
            stock.productId
          ),

          kategori: stringValue(
            stock.kategori
          ),

          brand: stringValue(
            stock.brand
          ),

          nama: stringValue(
            stock.nama
          ),

          stokAwal: integerValue(
            stock.stokAwal
          ),

          topup: integerValue(
            stock.topup
          ),

          stokAkhir: integerValue(
            stock.stokAkhir
          ),

          terjual: integerValue(
            stock.terjual
          ),

          harga: integerValue(
            stock.harga
          ),

          sourceSheet: stringValue(
            stock.sourceSheet
          ),

          sourceRow: integerValue(
            stock.sourceRow
          ),

          migratedAt:
            timestampValue(new Date())
        }
      });
    });


  return {

    documents: documents,

    productCount:
      Object.keys(productMap).length,

    stockCount:
      stockDocuments.length
  };
}


// ============================================================================
// ADD PRODUCT + STOCK
// ============================================================================

function addProductStock(
  productMap,
  stockDocuments,

  store,

  kategori,
  brand,

  nama,

  stokAwal,
  topup,
  stokAkhir,
  harga,

  sourceRow
) {

  const cleanNama =
    cleanString(nama);

  if (!cleanNama) return;


  const cleanBrand =
    cleanString(brand);


  // --------------------------------------------------------------------------
  // Product ID
  // --------------------------------------------------------------------------

  const productId =
    makeProductId(
      kategori,
      cleanBrand,
      cleanNama
    );


  // --------------------------------------------------------------------------
  // Product master
  // --------------------------------------------------------------------------

  if (!productMap[productId]) {

    productMap[productId] = {

      kode: productId,

      nama: cleanNama,

      kategori: kategori,

      brand: cleanBrand
    };
  }


  // --------------------------------------------------------------------------
  // Numeric values
  // --------------------------------------------------------------------------

  const awal =
    parseNumber(stokAwal);

  const tambah =
    parseNumber(topup);

  const akhir =
    parseNumber(stokAkhir);

  const hargaNumber =
    parseNumber(harga);


  const terjual =
    Math.max(
      0,
      (awal + tambah) - akhir
    );


  // --------------------------------------------------------------------------
  // Stock ID
  // --------------------------------------------------------------------------

  const stockId =
    makeSafeId(
      store.storeId +
      '_' +
      productId
    );


  // --------------------------------------------------------------------------
  // Stock document
  // --------------------------------------------------------------------------

  stockDocuments.push({

    collection: 'stocks',

    documentId: stockId,

    storeId:
      store.storeId,

    productId:
      productId,

    kategori:
      kategori,

    brand:
      cleanBrand,

    nama:
      cleanNama,

    stokAwal:
      awal,

    topup:
      tambah,

    stokAkhir:
      akhir,

    terjual:
      terjual,

    harga:
      hargaNumber,

    sourceSheet:
      store.namaSheet,

    sourceRow:
      sourceRow
  });
}


// ============================================================================
// FIRESTORE COMMIT
// ============================================================================

function firestoreCommitDocuments(
  documents,
  createOnly
) {

  if (!documents ||
      documents.length === 0) {

    return {
      success: true,
      written: 0,
      skipped: 0,
      errors: 0
    };
  }


  const accessToken =
    ScriptApp.getOAuthToken();

  const databasePath =
    'projects/' +
    FIREBASE_CONFIG.PROJECT_ID +
    '/databases/' +
    FIREBASE_CONFIG.DATABASE_ID;

  const url =
    'https://firestore.googleapis.com/v1/' +
    databasePath +
    '/documents:commit';


  let written = 0;
  let skipped = 0;
  let errors = 0;


  // --------------------------------------------------------------------------
  // Proses per batch
  // --------------------------------------------------------------------------

  for (
    let start = 0;
    start < documents.length;
    start += FIREBASE_CONFIG.BATCH_SIZE
  ) {

    const batch =
      documents.slice(
        start,
        start +
        FIREBASE_CONFIG.BATCH_SIZE
      );


    const writes = [];


    batch.forEach(function(doc) {

      const documentName =
        databasePath +
        '/documents/' +
        doc.collection +
        '/' +
        doc.documentId;


      const write = {

        update: {

          name: documentName,

          fields: doc.fields
        }
      };


      // ----------------------------------------------------------------------
      // CREATE ONLY
      //
      // Jika document sudah ada, Firestore tidak boleh menimpanya.
      // ----------------------------------------------------------------------

      if (createOnly) {

        write.currentDocument = {
          exists: false
        };
      }


      writes.push(write);
    });


    const payload = {
      writes: writes
    };


    Logger.log(
      '☁️ Commit batch ' +
      (Math.floor(
        start /
        FIREBASE_CONFIG.BATCH_SIZE
      ) + 1) +

      ' | ' +

      batch.length +
      ' documents'
    );


    const response =
      UrlFetchApp.fetch(
        url,
        {

          method: 'post',

          contentType:
            'application/json',

          headers: {
            Authorization:
              'Bearer ' +
              accessToken
          },

          payload:
            JSON.stringify(payload),

          muteHttpExceptions:
            true
        }
      );


    const code =
      response.getResponseCode();

    const text =
      response.getContentText();


    if (code >= 200 &&
        code < 300) {

      written += batch.length;

      Logger.log(
        '   ✅ Batch berhasil'
      );

    } else {

      // --------------------------------------------------------------
      // Jika CREATE_ONLY dan document sudah ada:
      //
      // Kita coba fallback:
      // baca document satu per satu dan hanya create yang belum ada.
      // --------------------------------------------------------------

      if (
        createOnly &&
        (
          code === 409 ||
          text.indexOf(
            'ALREADY_EXISTS'
          ) !== -1
        )
      ) {

        Logger.log(
          '   ℹ️ Sebagian/seluruh document mungkin sudah ada.'
        );

        const fallback =
          firestoreCreateMissingDocuments(
            batch,
            accessToken,
            databasePath
          );

        written +=
          fallback.written;

        skipped +=
          fallback.skipped;

        errors +=
          fallback.errors;

      } else {

        errors += batch.length;

        Logger.log(
          '   ❌ HTTP ' +
          code +
          ': ' +
          text
        );

        throw new Error(
          'Firestore commit gagal. HTTP ' +
          code +
          '\n' +
          text
        );
      }
    }
  }


  return {
    success: errors === 0,

    written: written,

    skipped: skipped,

    errors: errors
  };
}


// ============================================================================
// FALLBACK: CREATE DOCUMENT YANG BELUM ADA
// ============================================================================

function firestoreCreateMissingDocuments(
  batch,
  accessToken,
  databasePath
) {

  let written = 0;
  let skipped = 0;
  let errors = 0;


  batch.forEach(function(write) {

    const documentName =
      write.update.name;


    const getUrl =
      'https://firestore.googleapis.com/v1/' +
      documentName;


    // --------------------------------------------------------------
    // CEK EXISTING DOCUMENT
    // --------------------------------------------------------------

    const getResponse =
      UrlFetchApp.fetch(
        getUrl,
        {

          method: 'get',

          headers: {
            Authorization:
              'Bearer ' +
              accessToken
          },

          muteHttpExceptions:
            true
        }
      );


    const getCode =
      getResponse.getResponseCode();


    // --------------------------------------------------------------
    // SUDAH ADA
    // --------------------------------------------------------------

    if (getCode === 200) {

      skipped++;

      return;
    }


    // --------------------------------------------------------------
    // BELUM ADA → CREATE
    // --------------------------------------------------------------

    if (getCode === 404) {

      const createResponse =
        UrlFetchApp.fetch(
          'https://firestore.googleapis.com/v1/' +
          databasePath +
          '/documents:commit',
          {

            method: 'post',

            contentType:
              'application/json',

            headers: {
              Authorization:
                'Bearer ' +
                accessToken
            },

            payload:
              JSON.stringify({
                writes: [write]
              }),

            muteHttpExceptions:
              true
          }
        );


      const createCode =
        createResponse.getResponseCode();


      if (
        createCode >= 200 &&
        createCode < 300
      ) {

        written++;

      } else if (
        createCode === 409
      ) {

        // Kemungkinan dibuat proses lain
        skipped++;

      } else {

        errors++;

        Logger.log(
          '❌ Gagal create: ' +
          createResponse.getContentText()
        );
      }

      return;
    }


    // --------------------------------------------------------------
    // ERROR READ
    // --------------------------------------------------------------

    errors++;

    Logger.log(
      '❌ Gagal mengecek document: ' +
      documentName +
      ' HTTP ' +
      getCode
    );
  });


  return {
    written: written,
    skipped: skipped,
    errors: errors
  };
}


// ============================================================================
// TEST FIREBASE CONNECTION
// ============================================================================

function testFirebaseConnection() {
  validateFirebaseConfig();

  const token = ScriptApp.getOAuthToken();

  const projectId = FIREBASE_CONFIG.PROJECT_ID;
  const databaseId = FIREBASE_CONFIG.DATABASE_ID;

  const documentId = 'connection_test';
  const url =
    'https://firestore.googleapis.com/v1/projects/' +
    projectId +
    '/databases/' +
    databaseId +
    '/documents/_migration_test/' +
    documentId;

  const payload = {
    fields: {
      message: {
        stringValue: 'Firestore connection OK'
      },
      timestamp: {
        timestampValue: new Date().toISOString()
      }
    }
  };

  // ==========================================
  // 1. CREATE DOCUMENT
  // ==========================================

  let response = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + token
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  let code = response.getResponseCode();
  let body = response.getContentText();

  Logger.log('CREATE HTTP: ' + code);
  Logger.log(body);

  if (code < 200 || code >= 300) {
    Logger.log('❌ FIRESTORE CREATE GAGAL');
    return {
      success: false,
      step: 'create',
      http: code,
      response: body
    };
  }

  Logger.log('✅ CREATE DOCUMENT BERHASIL');


  // ==========================================
  // 2. READ DOCUMENT
  // ==========================================

  response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: {
      Authorization: 'Bearer ' + token
    },
    muteHttpExceptions: true
  });

  code = response.getResponseCode();
  body = response.getContentText();

  Logger.log('READ HTTP: ' + code);
  Logger.log(body);

  if (code < 200 || code >= 300) {
    Logger.log('❌ FIRESTORE READ GAGAL');

    return {
      success: false,
      step: 'read',
      http: code,
      response: body
    };
  }

  Logger.log('✅ READ DOCUMENT BERHASIL');


  // ==========================================
  // 3. DELETE DOCUMENT
  // ==========================================

  response = UrlFetchApp.fetch(url, {
    method: 'delete',
    headers: {
      Authorization: 'Bearer ' + token
    },
    muteHttpExceptions: true
  });

  code = response.getResponseCode();
  body = response.getContentText();

  Logger.log('DELETE HTTP: ' + code);
  Logger.log(body);

  if (code >= 200 && code < 300) {
    Logger.log('✅ DELETE TEST BERHASIL');
  } else {
    Logger.log('⚠️ TEST BERHASIL, TAPI DOKUMEN TEST GAGAL DIHAPUS');
  }


  Logger.log('======================================');
  Logger.log('✅ FIRESTORE CONNECTION BERHASIL');
  Logger.log('Project : ' + projectId);
  Logger.log('Database: ' + databaseId);
  Logger.log('======================================');

  return {
    success: true,
    projectId: projectId,
    databaseId: databaseId,
    message: 'Firestore berhasil diakses'
  };
}


// ============================================================================
// FIRESTORE VALUE HELPERS
// ============================================================================

function stringValue(value) {

  return {
    stringValue:
      String(value == null ? '' : value)
  };
}


function integerValue(value) {

  return {
    integerValue:
      String(
        Math.round(
          Number(value) || 0
        )
      )
  };
}


function doubleValue(value) {

  return {
    doubleValue:
      Number(value) || 0
  };
}


function booleanValue(value) {

  return {
    booleanValue:
      Boolean(value)
  };
}


function timestampValue(date) {

  return {
    timestampValue:
      new Date(date).toISOString()
  };
}


// ============================================================================
// STRING HELPERS
// ============================================================================

function cleanString(value) {

  if (
    value === null ||
    value === undefined
  ) {
    return '';
  }

  return String(value)
    .trim()
    .replace(/\s+/g, ' ');
}


function parseNumber(value) {

  if (
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return 0;
  }


  if (typeof value === 'number') {
    return Math.round(value);
  }


  const str =
    String(value)
      .trim();


  // Buang Rp, titik ribuan, spasi, dll.
  const cleaned =
    str.replace(
      /[^\d-]/g,
      ''
    );


  return parseInt(
    cleaned,
    10
  ) || 0;
}


// ============================================================================
// ID HELPERS
// ============================================================================

function makeSafeId(value) {

  return String(value || '')
    .toLowerCase()
    .trim()

    // Ubah spasi menjadi -
    .replace(/\s+/g, '-')

    // Hapus karakter aneh
    .replace(/[^a-z0-9_-]/g, '-')

    // Gabungan --- menjadi -
    .replace(/-+/g, '-')

    // Hapus - di awal/akhir
    .replace(/^-+|-+$/g, '')

    || 'unknown';
}


function makeProductId(
  kategori,
  brand,
  nama
) {

  const key =
    [
      kategori,
      brand,
      nama
    ]
      .filter(function(x) {
        return cleanString(x) !== '';
      })
      .join('-');


  return makeSafeId(key);
}


// ============================================================================
// SYNC BALIK: FIRESTORE (chatpos-otomax) -> GOOGLE SHEET `datastokbaru`
// ============================================================================
// Mapping di tab `konter_list` (DB_ID):
//   Kolom: konter (A) | nama sheet (B) | alamat (C) | warna (D) | kode_reseller (E)
//   (1 konter = 2 baris: pagi -> TODAY_PAGI, sore -> TODAY_SORE)
// ============================================================================

const CHATPOS_SYNC_CONFIG = {
  PROJECT_ID: 'chatpos-otomax',
  DATABASE_ID: '(default)',
  SHIFT_DOC_IDS: ['TODAY_PAGI', 'TODAY_SORE']
};

function syncDatastokbaruFromFirestoreDryRun() {
  return syncDatastokbaruFromFirestore({ dryRun: true });
}

function syncDatastokbaruFromFirestore(options) {
  const dryRun = Boolean(options && options.dryRun);
  const startedAt = Date.now();
  const modeLabel = dryRun ? 'DRY-RUN' : 'LIVE';

  Logger.log('============================================================');
  Logger.log(`🔄 SYNC FIRESTORE (${CHATPOS_SYNC_CONFIG.PROJECT_ID}) -> datastokbaru [${modeLabel}]`);
  Logger.log('============================================================');

  const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
  const ssStok = SpreadsheetApp.openById(CONFIG.STOK_ID);
  const mappings = getResellerShiftMappings(ssDb);

  if (mappings.length === 0) {
    Logger.log('⚠️ Tidak ada mapping di tab konter_list (pastikan kolom E: kode_reseller sudah terisi).');
    return { success: false, msg: 'Mapping kode_reseller di konter_list kosong.' };
  }

  let totalUpdatedCells = 0;
  let totalSkipped = 0;
  const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

  const props = PropertiesService.getScriptProperties();

  mappings.forEach(map => {
    CHATPOS_SYNC_CONFIG.SHIFT_DOC_IDS.forEach(shiftId => {
      const targetTabName = shiftId === 'TODAY_SORE' ? map.tabSore : map.tabPagi;
      if (!targetTabName) return;

      const docPath = `resellers/${map.resellerCode}/shift_snapshots/${shiftId}`;
      const snapDoc = fetchFirestoreDocument(docPath);
      if (!snapDoc || !snapDoc.fields) {
        Logger.log(`ℹ️ [${map.resellerCode}] ${shiftId}: belum ada dokumen.`);
        return;
      }

      const snapUpdatedAt = snapDoc.fields.updatedAt ? String(parseFirestoreNumber(snapDoc.fields.updatedAt)) : '0';
      const expUpdatedAt = snapDoc.fields.expensesUpdatedAt ? String(parseFirestoreNumber(snapDoc.fields.expensesUpdatedAt)) : '0';
      const activeDate = (snapDoc.fields.date && snapDoc.fields.date.stringValue) ? String(snapDoc.fields.date.stringValue) : todayStr;
      const stateKey = `SYNC_STATE_${map.resellerCode}_${shiftId}_${activeDate}`;
      const currentStamp = `${snapUpdatedAt}|${expUpdatedAt}`;
      const prevStamp = props.getProperty(stateKey) || '';

      // Hemat kuota (no-cost): jika snapshot & pengeluaran tidak berubah sejak sync terakhir, skip!
      if (!dryRun && prevStamp === currentStamp) {
        totalSkipped++;
        return;
      }

      const prevExpUpdatedAt = prevStamp.split('|')[1] || '';
      const shouldFetchExpenses = dryRun || prevExpUpdatedAt !== expUpdatedAt;

      const items = parseFirestoreArrayItems(snapDoc.fields.items);
      const uangCash = parseFirestoreUangCash(snapDoc.fields.uangCash);
      const saldoAkhirField = snapDoc.fields.saldoElektrikAkhir;
      const saldoAkhir = saldoAkhirField ? parseFirestoreNumber(saldoAkhirField) : null;
      const expenses = shouldFetchExpenses
        ? fetchTodayExpensesForShift(map.resellerCode, shiftId, activeDate)
        : null;

      const sheet = ssStok.getSheetByName(targetTabName);
      if (!sheet) {
        Logger.log(`⚠️ Tab '${targetTabName}' tidak ditemukan di datastokbaru.`);
        totalSkipped++;
        return;
      }

      const result = applySnapshotToStockSheet(
        sheet,
        items,
        saldoAkhir,
        uangCash,
        expenses,
        dryRun,
        `${map.resellerCode}/${shiftId} -> ${targetTabName}`
      );
      totalUpdatedCells += result.updated;
      totalSkipped += result.skipped;

      if (!dryRun) {
        props.setProperty(stateKey, currentStamp);
      }
    });
  });

  const elapsed = Date.now() - startedAt;
  Logger.log(`✅ Selesai [${modeLabel}] dalam ${elapsed}ms • Updated: ${totalUpdatedCells} • Skipped: ${totalSkipped}`);
  return { success: true, dryRun, updated: totalUpdatedCells, skipped: totalSkipped, elapsedMs: elapsed };
}

function getResellerShiftMappings(ssDb) {
  const sheet = ssDb.getSheetByName('konter_list');
  if (!sheet) return [];
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return [];

  const headers = data[0].map(h => String(h || '').trim().toLowerCase());
  const idxReseller = headers.indexOf('kode_reseller') >= 0 ? headers.indexOf('kode_reseller') : 4;

  // Format konter_list: konter (A) | nama sheet (B) | alamat (C) | warna (D) | kode_reseller (E)
  const byReseller = {};
  for (let i = 1; i < data.length; i++) {
    const code = String(data[i][idxReseller] || '').trim().toUpperCase();
    if (!code) continue;
    const konterName = String(data[i][0] || '').trim().toLowerCase();
    const sheetName = String(data[i][1] || '').trim();
    if (!sheetName) continue;

    if (!byReseller[code]) {
      byReseller[code] = { resellerCode: code, tabPagi: '', tabSore: '' };
    }
    if (konterName.includes('sore') || sheetName.toLowerCase().includes('sore')) {
      byReseller[code].tabSore = sheetName;
    } else {
      byReseller[code].tabPagi = sheetName;
    }
  }
  return Object.values(byReseller);
}

function fetchFirestoreDocument(docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/${docPath}`;
  const res = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code === 404) return null;
  if (code < 200 || code >= 300) {
    Logger.log(`❌ Firestore GET ${docPath} gagal (HTTP ${code}): ${res.getContentText()}`);
    return null;
  }
  return JSON.parse(res.getContentText());
}

function parseFirestoreArrayItems(field) {
  const arr = field && field.arrayValue && Array.isArray(field.arrayValue.values)
    ? field.arrayValue.values
    : [];
  return arr.map(v => {
    const f = (v.mapValue && v.mapValue.fields) || {};
    return {
      itemCode: f.itemCode ? String(f.itemCode.stringValue || '') : '',
      itemName: f.itemName ? String(f.itemName.stringValue || '') : '',
      brand: f.subCategory ? String(f.subCategory.stringValue || '') : (f.brand ? String(f.brand.stringValue || '') : ''),
      physicalStock: parseFirestoreNumber(f.physicalStock)
    };
  });
}

function parseFirestoreNumber(field) {
  if (!field) return 0;
  if (field.integerValue !== undefined) return parseInt(field.integerValue, 10) || 0;
  if (field.doubleValue !== undefined) return Number(field.doubleValue) || 0;
  if (field.stringValue !== undefined) return parseInt(String(field.stringValue).replace(/[^\d-]/g, ''), 10) || 0;
  return 0;
}

function parseFirestoreUangCash(field) {
  const arr = field && field.arrayValue && Array.isArray(field.arrayValue.values)
    ? field.arrayValue.values
    : [];
  return arr.map((v, i) => {
    const f = (v.mapValue && v.mapValue.fields) || {};
    return {
      row: f.row ? parseFirestoreNumber(f.row) : (48 + i),
      urut: f.urut ? parseFirestoreNumber(f.urut) : i,
      nama: f.nama ? String(f.nama.stringValue || '') : '',
      harga: parseFirestoreNumber(f.harga)
    };
  });
}

// Query hemat (runQuery): hanya membaca pengeluaran hari ini & shift aktif
function fetchTodayExpensesForShift(resellerCode, shiftId, todayStr) {
  const parent = `projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/resellers/${resellerCode}`;
  const url = `https://firestore.googleapis.com/v1/${parent}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: 'expenses' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'date' }, op: 'EQUAL', value: { stringValue: todayStr } } },
            { fieldFilter: { field: { fieldPath: 'shiftId' }, op: 'EQUAL', value: { stringValue: shiftId } } }
          ]
        }
      },
      limit: 14
    }
  };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    Logger.log(`❌ runQuery expenses ${resellerCode}/${shiftId} gagal (HTTP ${code}): ${res.getContentText()}`);
    return null;
  }
  const rows = JSON.parse(res.getContentText() || '[]');
  const list = [];
  rows.forEach(r => {
    if (!r.document || !r.document.fields) return;
    const f = r.document.fields;
    list.push({
      amount: parseFirestoreNumber(f.amount),
      note: f.note ? String(f.note.stringValue || '') : 'Biaya',
      createdAt: parseFirestoreNumber(f.createdAt)
    });
  });
  list.sort((a, b) => a.createdAt - b.createdAt);
  return list;
}

function applySnapshotToStockSheet(sheet, items, saldoAkhir, uangCash, expenses, dryRun, label) {
  const rows = sheet.getRange('B1:F307').getValues();
  const rowIndexByKey = {};
  const validAccBrands = ['KABEL DATA TOPLES', 'OTG', 'KEPALA CHARGER', 'EARPHONE', 'MMC', 'FLASH DISK', 'TRAVEL CHARGER', 'POWERBANK'];
  let curBrand = '-';

  for (let r = 2; r < rows.length; r++) {
    const colB = String(rows[r][0] || '').trim();
    const colC = String(rows[r][1] || '').trim();
    if (colB && colB !== '-' && colB !== '#N/A') {
      if (r >= 135) {
        const matched = validAccBrands.find(b => colB.toUpperCase().includes(b));
        if (matched) curBrand = matched;
        const { key } = normalizeProductKey(curBrand, colB);
        rowIndexByKey[key] = r;
        rowIndexByKey[normalizeProductKey('', colB).key] = r;
      } else {
        curBrand = colB;
      }
    }
    if (r < 135 && colC && colC !== '#N/A') {
      const { key } = normalizeProductKey(curBrand, colC);
      rowIndexByKey[key] = r;
      rowIndexByKey[normalizeProductKey('', colC).key] = r;
    }
  }

  let updated = 0;
  let skipped = 0;
  const colFValues = sheet.getRange('F1:F307').getValues();

  items.forEach(item => {
    const kFull = normalizeProductKey(item.brand, item.itemName).key;
    const kName = normalizeProductKey('', item.itemName).key;
    const rowIdx = rowIndexByKey[kFull] !== undefined ? rowIndexByKey[kFull] : rowIndexByKey[kName];
    if (rowIdx === undefined) {
      skipped++;
      return;
    }
    if (colFValues[rowIdx][0] !== item.physicalStock) {
      if (dryRun) {
        Logger.log(`  [DRY] ${label} row ${rowIdx + 1} (${item.itemName}): ${colFValues[rowIdx][0]} -> ${item.physicalStock}`);
      } else {
        colFValues[rowIdx][0] = item.physicalStock;
      }
      updated++;
    }
  });

  if (!dryRun && updated > 0) {
    sheet.getRange('F1:F307').setValues(colFValues);
  }
  if (saldoAkhir !== null && saldoAkhir >= 0) {
    const currentSaldo = sheet.getRange('S65').getValue();
    if (currentSaldo !== saldoAkhir) {
      if (dryRun) {
        Logger.log(`  [DRY] ${label} S65 (Saldo Listrik): ${currentSaldo} -> ${saldoAkhir}`);
      } else {
        sheet.getRange('S65').setValue(saldoAkhir);
      }
      updated++;
    }
  }

  // Sync Uang Cash (K48:L57)
  if (Array.isArray(uangCash) && uangCash.length > 0) {
    const currentCash = sheet.getRange('K48:L57').getValues();
    let cashChanged = false;
    for (let i = 0; i < 10; i++) {
      const u = uangCash[i];
      if (!u) continue;
      if (currentCash[i][0] !== u.harga || String(currentCash[i][1] || '') !== String(u.nama || '')) {
        currentCash[i][0] = u.harga;
        currentCash[i][1] = u.nama;
        cashChanged = true;
        updated++;
      }
    }
    if (cashChanged) {
      if (dryRun) Logger.log(`  [DRY] ${label} K48:L57 (Uang Cash) berubah`);
      else sheet.getRange('K48:L57').setValues(currentCash);
    }
  }

  // Sync Pengeluaran hari ini (N15:N28 = nominal, R15:R28 = keterangan)
  if (Array.isArray(expenses)) {
    const curNominal = sheet.getRange('N15:N28').getValues();
    const curKet = sheet.getRange('R15:R28').getValues();
    let expChanged = false;
    for (let i = 0; i < 14; i++) {
      const e = expenses[i];
      const targetNom = e ? e.amount : '';
      const targetKet = e ? e.note : '';
      if (String(curNominal[i][0] === '' ? '' : curNominal[i][0]) !== String(targetNom) || String(curKet[i][0] || '') !== String(targetKet)) {
        curNominal[i][0] = targetNom;
        curKet[i][0] = targetKet;
        expChanged = true;
        updated++;
      }
    }
    if (expChanged) {
      if (dryRun) Logger.log(`  [DRY] ${label} N15:N28 & R15:R28 (Pengeluaran) berubah (${expenses.length} item)`);
      else {
        sheet.getRange('N15:N28').setValues(curNominal);
        sheet.getRange('R15:R28').setValues(curKet);
      }
    }
  }

  return { updated, skipped };
}

function setupDatastokbaruSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'syncDatastokbaruFromFirestore')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncDatastokbaruFromFirestore')
    .timeBased()
    .everyMinutes(15)
    .create();
  Logger.log('✅ Trigger syncDatastokbaruFromFirestore aktif setiap 15 menit.');
}


// ============================================================================
// SEED AWAL: datastokbaru -> FIRESTORE (chatpos-otomax) HANYA YANG BELUM ADA
// ============================================================================

function seedMissingProductsToFirestoreDryRun() {
  return seedMissingProductsToFirestore({ dryRun: true });
}

function seedMissingProductsToFirestore(options) {
  const dryRun = Boolean(options && options.dryRun);
  const modeLabel = dryRun ? 'DRY-RUN' : 'LIVE';
  const startedAt = Date.now();

  Logger.log('============================================================');
  Logger.log(`🌱 SEED PRODUK BELUM ADA -> FIRESTORE (${CHATPOS_SYNC_CONFIG.PROJECT_ID}) [${modeLabel}]`);
  Logger.log('============================================================');

  const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
  const ssStok = SpreadsheetApp.openById(CONFIG.STOK_ID);
  const mappings = getResellerShiftMappings(ssDb);

  if (mappings.length === 0) {
    Logger.log('⚠️ Pastikan kolom E (kode_reseller) di tab konter_list sudah terisi.');
    return { success: false, msg: 'Mapping kode_reseller di konter_list kosong.' };
  }

  let createdStocks = 0;
  let skippedExisting = 0;
  let createdSnapshots = 0;
  const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');

  mappings.forEach(map => {
    const basePath = `resellers/${map.resellerCode}`;

    // Ambil daftar doc ID yang sudah ada di resellers/{kode}/stocks (1 kali GET per konter)
    const existingStockIds = listFirestoreDocIds(`${basePath}/stocks`);
    const nowTime = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm');
    const nowMs = Date.now();

    const shiftConfigs = [
      { shift: 'PAGI', shiftId: 'TODAY_PAGI', tabName: map.tabPagi },
      { shift: 'SORE', shiftId: 'TODAY_SORE', tabName: map.tabSore }
    ];

    shiftConfigs.forEach(sc => {
      if (!sc.tabName) return;
      const sheet = ssStok.getSheetByName(sc.tabName);
      if (!sheet) {
        Logger.log(`⚠️ Tab '${sc.tabName}' tidak ditemukan di datastokbaru.`);
        return;
      }

      const parsed = readStockItemsFromSheet(sheet);
      const snapshotItems = [];

      parsed.items.forEach(item => {
        const itemId = makeProductId(item.category, item.subCategory, item.itemName);
        snapshotItems.push({
          itemId: itemId,
          itemCode: itemId,
          itemName: item.itemName,
          category: item.category,
          subCategory: item.subCategory,
          initialStock: item.initialStock,
          topupStock: item.topupStock,
          physicalStock: item.physicalStock,
          soldStock: Math.max(0, item.initialStock + item.topupStock - item.physicalStock),
          unitPrice: item.unitPrice
        });

        if (existingStockIds.has(itemId)) {
          skippedExisting++;
          return;
        }

        existingStockIds.add(itemId);
        if (dryRun) {
          Logger.log(`  [DRY] CREATE ${basePath}/stocks/${itemId} (${item.itemName}) sisa=${item.physicalStock}`);
          createdStocks++;
        } else {
          const ok = createFirestoreDocumentIfMissing(`${basePath}/stocks/${itemId}`, {
            id: stringValue(itemId),
            itemCode: stringValue(itemId),
            itemName: stringValue(item.itemName),
            category: stringValue(item.category),
            subCategory: stringValue(item.subCategory),
            initialStock: integerValue(item.initialStock),
            topupStock: integerValue(item.topupStock),
            physicalStock: integerValue(item.physicalStock),
            soldStock: integerValue(Math.max(0, item.initialStock + item.topupStock - item.physicalStock)),
            unitPrice: integerValue(item.unitPrice),
            lastAuditedTime: stringValue(nowTime),
            shift: stringValue(sc.shift),
            shiftId: stringValue(sc.shiftId),
            updatedAt: integerValue(nowMs)
          });
          if (ok) createdStocks++;
          else skippedExisting++;
        }
      });

      // Seed snapshot shift (TODAY_PAGI / TODAY_SORE) hanya jika belum ada
      const snapPath = `${basePath}/shift_snapshots/${sc.shiftId}`;
      const existingSnap = fetchFirestoreDocument(snapPath);
      if (!existingSnap && snapshotItems.length > 0) {
        if (dryRun) {
          Logger.log(`  [DRY] CREATE ${snapPath} (${snapshotItems.length} item, saldo=${parsed.saldoElektrikAkhir}, uangCash=${parsed.uangCash.length})`);
          createdSnapshots++;
        } else {
          const ok = createFirestoreDocumentIfMissing(snapPath, {
            shiftId: stringValue(sc.shiftId),
            date: stringValue(todayStr),
            shift: stringValue(sc.shift),
            status: stringValue('OPEN'),
            saldoElektrikAwal: integerValue(parsed.saldoElektrikAwal),
            saldoElektrikTopup: integerValue(parsed.saldoElektrikTopup),
            saldoElektrikAkhir: integerValue(parsed.saldoElektrikAkhir),
            uangCash: {
              arrayValue: {
                values: parsed.uangCash.map(u => ({
                  mapValue: {
                    fields: {
                      row: integerValue(u.row),
                      urut: integerValue(u.urut),
                      nama: stringValue(u.nama),
                      harga: integerValue(u.harga)
                    }
                  }
                }))
              }
            },
            updatedAt: integerValue(nowMs),
            items: {
              arrayValue: {
                values: snapshotItems.map(it => ({
                  mapValue: {
                    fields: {
                      itemId: stringValue(it.itemId),
                      itemCode: stringValue(it.itemCode),
                      itemName: stringValue(it.itemName),
                      category: stringValue(it.category),
                      subCategory: stringValue(it.subCategory),
                      initialStock: integerValue(it.initialStock),
                      topupStock: integerValue(it.topupStock),
                      physicalStock: integerValue(it.physicalStock),
                      soldStock: integerValue(it.soldStock),
                      unitPrice: integerValue(it.unitPrice)
                    }
                  }
                }))
              }
            }
          });
          if (ok) createdSnapshots++;
        }
      }

      // Seed Pengeluaran hari ini ke resellers/{kode}/expenses/{id} (id deterministik agar tidak duplikat)
      parsed.pengeluaran.forEach(exp => {
        const expId = `SEED_${sc.shiftId}_R${exp.row}`;
        const expPath = `${basePath}/expenses/${expId}`;
        if (dryRun) {
          Logger.log(`  [DRY] CREATE ${expPath} (${exp.note}) nominal=${exp.amount}`);
        } else {
          createFirestoreDocumentIfMissing(expPath, {
            id: stringValue(expId),
            category: stringValue('Biaya Operasional'),
            amount: integerValue(exp.amount),
            note: stringValue(exp.note),
            attachmentName: { nullValue: null },
            timeString: stringValue(nowTime),
            date: stringValue(todayStr),
            shift: stringValue(sc.shift),
            shiftId: stringValue(sc.shiftId),
            operator: stringValue('Seed Sheet'),
            createdAt: integerValue(nowMs + exp.row)
          });
        }
      });
    });
  });

  const elapsed = Date.now() - startedAt;
  Logger.log(`✅ Seed [${modeLabel}] selesai dalam ${elapsed}ms • Created stocks: ${createdStocks} • Created snapshots: ${createdSnapshots} • Skipped (sudah ada): ${skippedExisting}`);
  return { success: true, dryRun, createdStocks, createdSnapshots, skippedExisting, elapsedMs: elapsed };
}

function listFirestoreDocIds(collectionPath) {
  const ids = new Set();
  let pageToken = '';
  do {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://firestore.googleapis.com/v1/projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/${collectionPath}?pageSize=300&mask.fieldPaths=id${tokenParam}`;
    const res = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) break;
    const json = JSON.parse(res.getContentText() || '{}');
    (json.documents || []).forEach(d => {
      const parts = String(d.name || '').split('/');
      if (parts.length > 0) ids.add(parts[parts.length - 1]);
    });
    pageToken = json.nextPageToken || '';
  } while (pageToken);
  return ids;
}

function createFirestoreDocumentIfMissing(docPath, fields) {
  const parts = docPath.split('/');
  const docId = parts.pop();
  const collectionPath = parts.join('/');
  const url = `https://firestore.googleapis.com/v1/projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/${collectionPath}?documentId=${encodeURIComponent(docId)}`;
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ fields: fields }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code === 409) return false; // sudah ada
  if (code < 200 || code >= 300) {
    Logger.log(`❌ CREATE ${docPath} gagal (HTTP ${code}): ${res.getContentText()}`);
    return false;
  }
  return true;
}

function readStockItemsFromSheet(sheet) {
  const allData = sheet.getRange('A1:S307').getDisplayValues();
  const rawValues = allData.slice(2, 307).map(r => r.slice(1, 9));
  const pengData = allData.slice(14, 28).map(r => r.slice(13, 18));
  const uangData = allData.slice(47, 57).map(r => r.slice(10, 12));
  const saldoRow = allData.slice(64, 65).map(r => r.slice(13, 19))[0] || [];
  const validAccBrands = ['KABEL DATA TOPLES', 'OTG', 'KEPALA CHARGER', 'EARPHONE', 'MMC', 'FLASH DISK', 'TRAVEL CHARGER', 'POWERBANK'];
  const items = [];

  const toInt = (v) => parseInt(String(v || '0').replace(/[^\d-]/g, ''), 10) || 0;

  let curBrand = 'Perdana';
  rawValues.slice(0, 43).forEach(r => {
    if (r[0] && r[0] !== '-') curBrand = String(r[0]).trim();
    if (r[1] && r[1] !== '#N/A') {
      items.push({
        category: 'Perdana', subCategory: curBrand, itemName: String(r[1]).trim(),
        initialStock: toInt(r[2]), topupStock: toInt(r[3]), physicalStock: toInt(r[4]), unitPrice: toInt(r[6])
      });
    }
  });
  rawValues.slice(46, 128).forEach(r => {
    if (r[0] && r[0] !== '-') curBrand = String(r[0]).trim();
    if (r[1] && r[1] !== '#N/A') {
      items.push({
        category: 'Voucher', subCategory: curBrand, itemName: String(r[1]).trim(),
        initialStock: toInt(r[2]), topupStock: toInt(r[3]), physicalStock: toInt(r[4]), unitPrice: toInt(r[6])
      });
    }
  });
  let curAccBrand = '-';
  rawValues.slice(133, 305).forEach(r => {
    if (r[0] && r[0] !== '#N/A' && r[0] !== '-') {
      const colB = String(r[0]).trim();
      const matched = validAccBrands.find(b => colB.toUpperCase().includes(b));
      if (matched) {
        curAccBrand = matched;
        if (!String(r[2] || '').trim() && !String(r[6] || '').trim()) return;
      }
      items.push({
        category: 'Aksesoris', subCategory: curAccBrand, itemName: colB,
        initialStock: toInt(r[2]), topupStock: toInt(r[3]), physicalStock: toInt(r[4]), unitPrice: toInt(r[6])
      });
    }
  });

  // Pengeluaran (baris 15-28, kolom N..R)
  const pengeluaran = [];
  pengData.forEach((r, i) => {
    if (r[0] || r[4]) {
      pengeluaran.push({
        row: 15 + i,
        amount: toInt(r[0]),
        note: String(r[4] || 'Biaya').trim()
      });
    }
  });

  // Uang Cash (baris 48-57, kolom K..L)
  const uangCash = [];
  for (let i = 0; i < 10; i++) {
    const r = uangData[i] || ['', ''];
    uangCash.push({
      row: 48 + i,
      urut: i,
      nama: String(r[1] || '').trim(),
      harga: toInt(r[0])
    });
  }

  return {
    items: items,
    pengeluaran: pengeluaran,
    uangCash: uangCash,
    saldoElektrikAwal: toInt(saldoRow[0] || 0),
    saldoElektrikTopup: toInt(saldoRow[3] || 0),
    saldoElektrikAkhir: toInt(saldoRow[5] || saldoRow[0] || 0),
    saldoElektrik: toInt(saldoRow[5] || saldoRow[0] || 0)
  };
}


// ============================================================================
// REAL-TIME PUSH: EDIT LANGSUNG DI GOOGLE SHEET (datastokbaru) -> FIRESTORE
// Hemat kuota (no-cost): hanya push 1 data/sel yang diubah!
// ============================================================================

function setupDatastokbaruEditTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'onDatastokbaruEdit')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onDatastokbaruEdit')
    .forSpreadsheet(CONFIG.STOK_ID)
    .onEdit()
    .create();
  Logger.log('✅ Installable trigger onDatastokbaruEdit aktif di datastokbaru.');
}

function patchFirestoreDocument(docPath, fields, updateMaskFieldPaths) {
  const maskQuery = Array.isArray(updateMaskFieldPaths) && updateMaskFieldPaths.length > 0
    ? '?' + updateMaskFieldPaths.map(p => 'updateMask.fieldPaths=' + encodeURIComponent(p)).join('&')
    : '';
  const url = `https://firestore.googleapis.com/v1/projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/${docPath}${maskQuery}`;
  const res = UrlFetchApp.fetch(url, {
    method: 'patch',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ fields: fields }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    Logger.log(`❌ PATCH ${docPath} gagal (HTTP ${code}): ${res.getContentText()}`);
    return false;
  }
  return true;
}

function deleteFirestoreDocument(docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${CHATPOS_SYNC_CONFIG.PROJECT_ID}/databases/${CHATPOS_SYNC_CONFIG.DATABASE_ID}/documents/${docPath}`;
  const res = UrlFetchApp.fetch(url, {
    method: 'delete',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code === 404) return true;
  if (code < 200 || code >= 300) {
    Logger.log(`❌ DELETE ${docPath} gagal (HTTP ${code}): ${res.getContentText()}`);
    return false;
  }
  return true;
}

function resolveSheetToResellerShift(sheetName) {
  const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
  const mappings = getResellerShiftMappings(ssDb);
  const target = String(sheetName || '').trim().toLowerCase();
  for (let i = 0; i < mappings.length; i++) {
    const m = mappings[i];
    if (String(m.tabPagi || '').trim().toLowerCase() === target) {
      return { resellerCode: m.resellerCode, shift: 'PAGI', shiftId: 'TODAY_PAGI' };
    }
    if (String(m.tabSore || '').trim().toLowerCase() === target) {
      return { resellerCode: m.resellerCode, shift: 'SORE', shiftId: 'TODAY_SORE' };
    }
  }
  return null;
}

function updateSyncStampProperty(resellerCode, shiftId, todayStr, newSnapUpdatedAt, newExpUpdatedAt) {
  const props = PropertiesService.getScriptProperties();
  const stateKey = `SYNC_STATE_${resellerCode}_${shiftId}_${todayStr}`;
  const prevParts = String(props.getProperty(stateKey) || '0|0').split('|');
  const sUpd = newSnapUpdatedAt !== null ? String(newSnapUpdatedAt) : (prevParts[0] || '0');
  const eUpd = newExpUpdatedAt !== null ? String(newExpUpdatedAt) : (prevParts[1] || '0');
  props.setProperty(stateKey, `${sUpd}|${eUpd}`);
}

function onDatastokbaruEdit(e) {
  if (!e || !e.range) return;
  const range = e.range;
  const sheet = range.getSheet();
  const row = range.getRow();
  const col = range.getColumn();

  // Abaikan edit multi-sel besar supaya tidak boros kuota
  if (range.getNumRows() > 1 || range.getNumColumns() > 1) return;

  const isPengeluaran = row >= 15 && row <= 28 && (col === 14 || col === 18); // N atau R
  const isUangCash = row >= 48 && row <= 57 && (col === 11 || col === 12);    // K atau L
  const isSaldoElektrik = row === 65 && (col === 14 || col === 17 || col === 19); // N, Q, S
  const isStokBarang = row >= 3 && row <= 307 && (col === 4 || col === 5 || col === 6 || col === 8); // D, E, F, H
  if (!isPengeluaran && !isUangCash && !isSaldoElektrik && !isStokBarang) return;

  const target = resolveSheetToResellerShift(sheet.getName());
  if (!target) return;

  const toInt = (v) => parseInt(String(v || '0').replace(/[^\d-]/g, ''), 10) || 0;
  const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const nowTime = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm');
  const nowMs = Date.now();
  const basePath = `resellers/${target.resellerCode}`;
  const snapPath = `${basePath}/shift_snapshots/${target.shiftId}`;

  // 1. PENGELUARAN (N15:N28 nominal, R15:R28 keterangan)
  if (isPengeluaran) {
    const snapDoc = fetchFirestoreDocument(snapPath);
    const activeDate = (snapDoc && snapDoc.fields && snapDoc.fields.date && snapDoc.fields.date.stringValue)
      ? String(snapDoc.fields.date.stringValue)
      : todayStr;
    const expId = `SEED_${target.shiftId}_R${row}`;
    const expPath = `${basePath}/expenses/${expId}`;
    const rowVals = sheet.getRange(row, 14, 1, 5).getDisplayValues()[0]; // N..R
    const nominalRaw = String(rowVals[0] || '').trim();
    const ketRaw = String(rowVals[4] || '').trim();

    if (!nominalRaw && !ketRaw) {
      deleteFirestoreDocument(expPath);
    } else {
      patchFirestoreDocument(expPath, {
        id: stringValue(expId),
        category: stringValue('Biaya Operasional'),
        amount: integerValue(toInt(nominalRaw)),
        note: stringValue(ketRaw || 'Biaya'),
        attachmentName: { nullValue: null },
        timeString: stringValue(nowTime),
        date: stringValue(activeDate),
        shift: stringValue(target.shift),
        shiftId: stringValue(target.shiftId),
        operator: stringValue('Edit Sheet'),
        createdAt: integerValue(nowMs)
      }, ['id', 'category', 'amount', 'note', 'attachmentName', 'timeString', 'date', 'shift', 'shiftId', 'operator', 'createdAt']);
    }
    patchFirestoreDocument(snapPath, { expensesUpdatedAt: integerValue(nowMs) }, ['expensesUpdatedAt']);
    updateSyncStampProperty(target.resellerCode, target.shiftId, activeDate, null, nowMs);
    return;
  }

  // 2. UANG CASH (K48:L57)
  if (isUangCash) {
    const uangData = sheet.getRange('K48:L57').getDisplayValues();
    const uangCash = [];
    for (let i = 0; i < 10; i++) {
      const r = uangData[i] || ['', ''];
      uangCash.push({
        row: 48 + i,
        urut: i,
        nama: String(r[1] || '').trim(),
        harga: toInt(r[0])
      });
    }
    patchFirestoreDocument(snapPath, {
      uangCash: {
        arrayValue: {
          values: uangCash.map(u => ({
            mapValue: {
              fields: {
                row: integerValue(u.row),
                urut: integerValue(u.urut),
                nama: stringValue(u.nama),
                harga: integerValue(u.harga)
              }
            }
          }))
        }
      },
      updatedAt: integerValue(nowMs)
    }, ['uangCash', 'updatedAt']);
    updateSyncStampProperty(target.resellerCode, target.shiftId, todayStr, nowMs, null);
    return;
  }

  // 3. SALDO ELEKTRIK (N65=awal, Q65=topup, S65=akhir)
  if (isSaldoElektrik) {
    const saldoRow = sheet.getRange('N65:S65').getDisplayValues()[0] || [];
    const fields = { updatedAt: integerValue(nowMs) };
    const mask = ['updatedAt'];
    if (col === 14) { fields.saldoElektrikAwal = integerValue(toInt(saldoRow[0])); mask.push('saldoElektrikAwal'); }
    if (col === 17) { fields.saldoElektrikTopup = integerValue(toInt(saldoRow[3])); mask.push('saldoElektrikTopup'); }
    if (col === 19) { fields.saldoElektrikAkhir = integerValue(toInt(saldoRow[5])); mask.push('saldoElektrikAkhir'); }
    patchFirestoreDocument(snapPath, fields, mask);
    updateSyncStampProperty(target.resellerCode, target.shiftId, todayStr, nowMs, null);
    return;
  }

  // 4. STOK BARANG (baris 3..307, kolom D=awal, E=topup, F=sisa, H=harga)
  if (isStokBarang) {
    const rawIdx = row - 3; // 0..304
    let category = '';
    if (rawIdx >= 0 && rawIdx < 43) category = 'Perdana';
    else if (rawIdx >= 46 && rawIdx < 128) category = 'Voucher';
    else if (rawIdx >= 133 && rawIdx < 305) category = 'Aksesoris';
    else return;

    const colBC = sheet.getRange(3, 2, row - 2, 2).getDisplayValues();
    const rowFull = sheet.getRange(row, 2, 1, 8).getDisplayValues()[0]; // B..I
    const validAccBrands = ['KABEL DATA TOPLES', 'OTG', 'KEPALA CHARGER', 'EARPHONE', 'MMC', 'FLASH DISK', 'TRAVEL CHARGER', 'POWERBANK'];
    let curBrand = category === 'Aksesoris' ? '-' : 'Perdana';
    for (let i = 0; i < colBC.length; i++) {
      const bVal = String(colBC[i][0] || '').trim();
      if (!bVal || bVal === '-' || bVal === '#N/A') continue;
      if (category === 'Aksesoris') {
        const matched = validAccBrands.find(b => bVal.toUpperCase().includes(b));
        if (matched) curBrand = matched;
      } else {
        curBrand = bVal;
      }
    }

    const itemName = category === 'Aksesoris'
      ? String(rowFull[0] || '').trim()
      : String(rowFull[1] || '').trim();
    if (!itemName || itemName === '#N/A' || itemName === '-') return;

    const initialStock = toInt(rowFull[2]);
    const topupStock = toInt(rowFull[3]);
    const physicalStock = toInt(rowFull[4]);
    const unitPrice = toInt(rowFull[6]);
    const soldStock = Math.max(0, initialStock + topupStock - physicalStock);
    const itemId = makeProductId(category, curBrand, itemName);

    patchFirestoreDocument(`${basePath}/stocks/${itemId}`, {
      initialStock: integerValue(initialStock),
      topupStock: integerValue(topupStock),
      physicalStock: integerValue(physicalStock),
      soldStock: integerValue(soldStock),
      unitPrice: integerValue(unitPrice),
      lastAuditedTime: stringValue(nowTime),
      updatedAt: integerValue(nowMs)
    }, ['initialStock', 'topupStock', 'physicalStock', 'soldStock', 'unitPrice', 'lastAuditedTime', 'updatedAt']);

    // Update 1 item saja di shift_snapshots/{shiftId}.items
    const snapDoc = fetchFirestoreDocument(snapPath);
    if (snapDoc && snapDoc.fields && snapDoc.fields.items && snapDoc.fields.items.arrayValue) {
      const values = snapDoc.fields.items.arrayValue.values || [];
      let found = false;
      for (let i = 0; i < values.length; i++) {
        const f = values[i].mapValue && values[i].mapValue.fields;
        if (!f) continue;
        const idVal = (f.itemId && f.itemId.stringValue) || (f.itemCode && f.itemCode.stringValue) || '';
        if (idVal === itemId) {
          f.initialStock = integerValue(initialStock);
          f.topupStock = integerValue(topupStock);
          f.physicalStock = integerValue(physicalStock);
          f.soldStock = integerValue(soldStock);
          f.unitPrice = integerValue(unitPrice);
          found = true;
          break;
        }
      }
      if (found) {
        patchFirestoreDocument(snapPath, {
          items: { arrayValue: { values: values } },
          updatedAt: integerValue(nowMs)
        }, ['items', 'updatedAt']);
        updateSyncStampProperty(target.resellerCode, target.shiftId, todayStr, nowMs, null);
      }
    }
  }
}


// ============================================================================
// ROLLOVER HARIAN: datastokbaru -> FIRESTORE shift_snapshots (1x sehari, 04:00-05:00)
// Hemat kuota (no-cost): hanya 1 write per shift (~6 write/hari total).
// ============================================================================

function setupDailyRolloverSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'syncDailyRolloverSheetToFirestore')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncDailyRolloverSheetToFirestore')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();
  Logger.log('✅ Trigger syncDailyRolloverSheetToFirestore aktif setiap hari pukul 04:00-05:00.');
}

function syncDailyRolloverSheetToFirestore() {
  const startedAt = Date.now();
  const ssDb = SpreadsheetApp.openById(CONFIG.DB_ID);
  const ssStok = SpreadsheetApp.openById(CONFIG.STOK_ID);
  const mappings = getResellerShiftMappings(ssDb);
  if (mappings.length === 0) {
    Logger.log('⚠️ Mapping kode_reseller di konter_list kosong.');
    return { success: false, msg: 'Mapping kode_reseller kosong.' };
  }

  const todayStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const nowMs = Date.now();
  let updatedSnapshots = 0;

  mappings.forEach(map => {
    const shiftConfigs = [
      { shift: 'PAGI', shiftId: 'TODAY_PAGI', tabName: map.tabPagi },
      { shift: 'SORE', shiftId: 'TODAY_SORE', tabName: map.tabSore }
    ];

    shiftConfigs.forEach(sc => {
      if (!sc.tabName) return;
      const sheet = ssStok.getSheetByName(sc.tabName);
      if (!sheet) {
        Logger.log(`⚠️ Tab '${sc.tabName}' tidak ditemukan di datastokbaru.`);
        return;
      }

      const parsed = readStockItemsFromSheet(sheet);
      const snapshotItems = parsed.items.map(item => {
        const itemId = makeProductId(item.category, item.subCategory, item.itemName);
        return {
          itemId: itemId,
          itemCode: itemId,
          itemName: item.itemName,
          category: item.category,
          subCategory: item.subCategory,
          initialStock: item.initialStock,
          topupStock: item.topupStock,
          physicalStock: item.physicalStock,
          soldStock: Math.max(0, item.initialStock + item.topupStock - item.physicalStock),
          unitPrice: item.unitPrice
        };
      });

      const snapPath = `resellers/${map.resellerCode}/shift_snapshots/${sc.shiftId}`;
      const ok = patchFirestoreDocument(snapPath, {
        shiftId: stringValue(sc.shiftId),
        date: stringValue(todayStr),
        shift: stringValue(sc.shift),
        status: stringValue('OPEN'),
        saldoElektrikAwal: integerValue(parsed.saldoElektrikAwal),
        saldoElektrikTopup: integerValue(parsed.saldoElektrikTopup),
        saldoElektrikAkhir: integerValue(parsed.saldoElektrikAkhir),
        uangCash: {
          arrayValue: {
            values: parsed.uangCash.map(u => ({
              mapValue: {
                fields: {
                  row: integerValue(u.row),
                  urut: integerValue(u.urut),
                  nama: stringValue(u.nama),
                  harga: integerValue(u.harga)
                }
              }
            }))
          }
        },
        items: {
          arrayValue: {
            values: snapshotItems.map(it => ({
              mapValue: {
                fields: {
                  itemId: stringValue(it.itemId),
                  itemCode: stringValue(it.itemCode),
                  itemName: stringValue(it.itemName),
                  category: stringValue(it.category),
                  subCategory: stringValue(it.subCategory),
                  initialStock: integerValue(it.initialStock),
                  topupStock: integerValue(it.topupStock),
                  physicalStock: integerValue(it.physicalStock),
                  soldStock: integerValue(it.soldStock),
                  unitPrice: integerValue(it.unitPrice)
                }
              }
            }))
          }
        },
        updatedAt: integerValue(nowMs),
        expensesUpdatedAt: integerValue(nowMs)
      }, [
        'shiftId', 'date', 'shift', 'status',
        'saldoElektrikAwal', 'saldoElektrikTopup', 'saldoElektrikAkhir',
        'uangCash', 'items', 'updatedAt', 'expensesUpdatedAt'
      ]);

      if (ok) {
        updateSyncStampProperty(map.resellerCode, sc.shiftId, todayStr, nowMs, nowMs);
        updatedSnapshots++;
      }
    });
  });

  const elapsed = Date.now() - startedAt;
  Logger.log(`✅ Rollover harian selesai dalam ${elapsed}ms • Snapshot diperbarui: ${updatedSnapshots}`);
  return { success: true, updatedSnapshots, elapsedMs: elapsed };
}
