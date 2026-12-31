import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  writeBatch,
  query,
  where
} from 'firebase/firestore'
import { db, isFirebaseConfigured } from './firebase'

function getTodayDateStr() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function normalizeShift(shift) {
  const s = String(shift || '').trim().toUpperCase()
  return s.includes('SORE') ? 'SORE' : 'PAGI'
}

function getShiftId(shift) {
  return `TODAY_${normalizeShift(shift)}`
}

function getResellerCode(payload) {
  return String(
    payload?.kodeReseller ||
      payload?.resellerCode ||
      import.meta.env.VITE_DEFAULT_RESELLER_CODE ||
      localStorage.getItem('RESELLER_CODE') ||
      localStorage.getItem('STORE_NAME') ||
      ''
  ).trim().toUpperCase()
}

function makeDocId(prefix, raw) {
  return `${prefix}_${String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}`
}

export function canUseFirestoreStock() {
  return import.meta.env.VITE_USE_FIRESTORE_STOCK === 'true' && isFirebaseConfigured
}

const FS_META_CACHE_PREFIX = 'FS_STOCK_META_V2_'

function readFsMetaCache(resellerCode, shiftId) {
  try {
    const raw = localStorage.getItem(`${FS_META_CACHE_PREFIX}${resellerCode}_${shiftId}`)
    return raw ? JSON.parse(raw) : null
  } catch (e) {
    return null
  }
}

function writeFsMetaCache(resellerCode, shiftId, value) {
  try {
    localStorage.setItem(`${FS_META_CACHE_PREFIX}${resellerCode}_${shiftId}`, JSON.stringify(value))
  } catch (e) {}
}

export async function firestoreGetStok(payload) {
  const resellerCode = getResellerCode(payload)
  if (!resellerCode) {
    return { success: false, msg: 'Kode reseller belum diatur untuk Firestore.' }
  }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)

  const today = getTodayDateStr()
  const basePath = `resellers/${resellerCode}`
  const snapshotRef = doc(db, `${basePath}/shift_snapshots/${shiftId}`)

  // Baca snapshot dulu (1 read) untuk cek activeDate & timestamp perubahan.
  // Jika timestamp comments/expenses sama dengan cache lokal, lewati getDocs untuk hemat read!
  const snapDoc = await getDoc(snapshotRef)
  const snapData = snapDoc.exists() ? (snapDoc.data() || {}) : {}
  const activeDate = snapData.date ? String(snapData.date) : today
  const commentsUpdatedAt = String(snapData.commentsUpdatedAt ?? '0')
  const expensesUpdatedAt = String(snapData.expensesUpdatedAt ?? '0')
  const metaCache = readFsMetaCache(resellerCode, shiftId)
  const sameDate = Boolean(metaCache && metaCache.activeDate === activeDate)

  const needComments = !sameDate || metaCache.commentsUpdatedAt !== commentsUpdatedAt || !metaCache.commentsByKey
  const needExpenses = !sameDate || metaCache.expensesUpdatedAt !== expensesUpdatedAt || !Array.isArray(metaCache.expenseResults)

  const readTasks = []
  if (needComments) {
    readTasks.push(getDocs(query(collection(db, `${basePath}/stock_comments`), where('date', '==', activeDate))))
  } else {
    readTasks.push(Promise.resolve(null))
  }
  if (needExpenses) {
    readTasks.push(getDocs(query(collection(db, `${basePath}/expenses`), where('date', '==', activeDate))))
  } else {
    readTasks.push(Promise.resolve(null))
  }

  const [commentsSnap, expensesSnap] = await Promise.all(readTasks)

  let activeComments = sameDate && metaCache.commentsByKey ? metaCache.commentsByKey : {}
  if (commentsSnap) {
    activeComments = {}
    commentsSnap.forEach((d) => {
      const c = d.data()
      if (!c) return
      if (c.shiftId && c.shiftId !== shiftId) return
      const isTopup = String(c.correctionField || '').toUpperCase() === 'TOPUP_STOCK'
      const entry = { id: d.id, value: c.reportedValue ?? '' }
      const keys = new Set()
      if (c.itemCode) keys.add(String(c.itemCode).trim().toLowerCase())
      if (c.itemName) keys.add(String(c.itemName).trim().toLowerCase())
      if (keys.size === 0) keys.add(String(d.id).toLowerCase())
      keys.forEach((key) => {
        if (!activeComments[key]) activeComments[key] = {}
        if (isTopup) activeComments[key].topup = entry
        else activeComments[key].awal = entry
      })
    })
  }

  const snapshotItems = Array.isArray(snapData.items) ? snapData.items : null

  let rawItems = snapshotItems
  if (!rawItems || rawItems.length === 0) {
    const stocksSnap = await getDocs(collection(db, `${basePath}/stocks`))
    rawItems = stocksSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
  }

  const results = rawItems.map((item, idx) => {
    const codeKey = String(item.itemCode || item.id || '').trim().toLowerCase()
    const nameKey = String(item.itemName || item.nama || '').trim().toLowerCase()
    const comment = (codeKey && activeComments[codeKey]) || (nameKey && activeComments[nameKey]) || {}
    return {
      id: item.id || item.itemId || item.itemCode || String(idx),
      itemCode: item.itemCode || item.id || '',
      kategori: item.category || item.kategori || 'Aksesoris',
      brand: item.subCategory || item.brand || '-',
      nama: item.itemName || item.nama || '',
      awal: String(item.initialStock ?? item.awal ?? 0),
      topup: String(item.topupStock ?? item.topup ?? 0),
      stok: String(item.physicalStock ?? item.stok ?? 0),
      harga: String(item.unitPrice ?? item.harga ?? 0),
      tipe: item.tipe || 'barang',
      row: item.row || idx + 3,
      awalReported: Boolean(comment.awal),
      topupReported: Boolean(comment.topup),
      awalReportedVal: comment.awal ? String(comment.awal.value) : '',
      topupReportedVal: comment.topup ? String(comment.topup.value) : '',
      rowAwal: comment.awal ? comment.awal.id : '',
      rowTopup: comment.topup ? comment.topup.id : ''
    }
  })

  let expenseResults = sameDate && Array.isArray(metaCache.expenseResults) ? metaCache.expenseResults : []
  if (expensesSnap) {
    expenseResults = []
    expensesSnap.forEach((d) => {
      const e = d.data() || {}
      if (e.date && e.date !== activeDate) return
      if (e.shiftId && e.shiftId !== shiftId) return
      expenseResults.push({
        id: e.id || d.id,
        row: d.id,
        kategori: 'Pengeluaran',
        brand: '-',
        nama: e.note || e.ket || 'Biaya',
        awal: '0',
        topup: '0',
        stok: '0',
        harga: String(e.amount ?? e.nominal ?? 0),
        tipe: 'uang',
        timeString: e.timeString || '',
        createdAt: e.createdAt || 0
      })
    })
    expenseResults.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }

  writeFsMetaCache(resellerCode, shiftId, {
    activeDate,
    commentsUpdatedAt,
    expensesUpdatedAt,
    commentsByKey: activeComments,
    expenseResults
  })

  const uangCashResults = Array.isArray(snapData.uangCash)
    ? snapData.uangCash.map((u, i) => ({
        kategori: 'Uang',
        row: u.row || 48 + i,
        nama: u.nama || '',
        harga: String(u.harga ?? 0),
        tipe: 'info',
        urut: u.urut ?? i
      }))
    : []

  const saldoResult = snapDoc.exists()
    ? [{
        kategori: 'Elektrik',
        row: 65,
        nama: 'Saldo Listrik',
        awal: String(snapData.saldoElektrikAwal ?? 0),
        topup: String(snapData.saldoElektrikTopup ?? 0),
        stok: String(snapData.saldoElektrikAkhir ?? snapData.saldoElektrikAwal ?? 0),
        tipe: 'saldo'
      }]
    : []

  return {
    success: true,
    msg: 'Data Loaded (Firestore)',
    data: [...results, ...expenseResults, ...uangCashResults, ...saldoResult],
    _metadata: {
      cached: false,
      source: 'firestore',
      shiftId,
      timestamp: Date.now()
    }
  }
}

export async function firestoreBatchUpdateStok(payload) {
  const resellerCode = getResellerCode(payload)
  if (!resellerCode) {
    return { success: false, msg: 'Kode reseller belum diatur untuk Firestore.' }
  }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  const operator = String(payload?.user || localStorage.getItem('USER_NAME') || 'Kasir')
  const today = getTodayDateStr()
  const nowMs = Date.now()
  const nowTime = new Date(nowMs).toTimeString().slice(0, 5)
  const basePath = `resellers/${resellerCode}`

  const items = Array.isArray(payload?.items) ? payload.items : []
  if (items.length === 0) {
    return { success: false, msg: 'Tidak ada item stok untuk disimpan.' }
  }

  const batch = writeBatch(db)
  const snapshotItems = []
  const cashUpdates = []
  let newSaldoElektrikAkhir = null

  const snapRef = doc(db, `${basePath}/shift_snapshots/${shiftId}`)
  const existingSnap = await getDoc(snapRef)
  const existingSnapData = existingSnap.exists() ? (existingSnap.data() || {}) : {}
  const activeDate = existingSnapData.date ? String(existingSnapData.date) : today

  items.forEach((item) => {
    const newSisa = Number(String(item.stokBaru ?? item.stok ?? '0').replace(/[^\d-]/g, '')) || 0

    // Khusus Saldo Listrik / Elektrik: simpan ke field saldoElektrikAkhir di shift_snapshots
    if (item.tipe === 'saldo' || String(item.kategori || '').toLowerCase() === 'elektrik') {
      newSaldoElektrikAkhir = newSisa
      return
    }

    // Khusus Uang Cash (tipe 'info'): update array uangCash di shift_snapshots, JANGAN buat card stok baru
    if (item.tipe === 'info' || String(item.kategori || '').toLowerCase() === 'uang') {
      cashUpdates.push({
        row: Number(item.row) || 0,
        nama: String(item.nama || ''),
        harga: newSisa
      })
      return
    }

    const itemCode = String(item.itemCode || item.id || makeDocId('item', item.nama))
    const itemId = String(item.id || itemCode)
    const awal = Number(String(item.awal ?? '0').replace(/[^\d-]/g, '')) || 0
    const topup = Number(String(item.topup ?? '0').replace(/[^\d-]/g, '')) || 0
    const oldSisa = Number(String(item.stok ?? '0').replace(/[^\d-]/g, '')) || 0
    const newSold = Math.max(0, awal + topup - newSisa)
    const diff = newSisa - oldSisa

    const stockData = {
      id: itemId,
      itemCode,
      itemName: String(item.nama || ''),
      category: String(item.kategori || 'Aksesoris'),
      subCategory: String(item.brand || ''),
      initialStock: awal,
      topupStock: topup,
      physicalStock: newSisa,
      soldStock: newSold,
      unitPrice: Number(String(item.harga || '0').replace(/[^\d-]/g, '')) || 0,
      lastAuditedTime: nowTime,
      shift,
      shiftId,
      updatedAt: nowMs
    }

    batch.set(doc(db, `${basePath}/stocks/${itemId}`), stockData, { merge: true })

    if (diff !== 0) {
      const mutId = `${shiftId}_${itemId}_${nowMs}`
      batch.set(doc(db, `${basePath}/stock_mutations/${mutId}`), {
        id: mutId,
        date: activeDate,
        shift,
        shiftId,
        itemCode,
        itemName: stockData.itemName,
        type: diff > 0 ? 'IN' : 'OUT',
        qty: diff,
        stockBefore: oldSisa,
        stockAfter: newSisa,
        unitPrice: stockData.unitPrice,
        refType: 'OPNAME',
        refId: itemId,
        operator,
        note: `Update:${newSisa} (${shiftId})`,
        createdAt: nowMs
      })
    }

    snapshotItems.push({
      itemId,
      itemCode,
      itemName: stockData.itemName,
      category: stockData.category,
      subCategory: stockData.subCategory,
      initialStock: awal,
      topupStock: topup,
      physicalStock: newSisa,
      soldStock: newSold,
      unitPrice: stockData.unitPrice
    })
  })

  if (snapshotItems.length > 0) {
    await batch.commit()
  }

  // Update snapshot shift aktif (TODAY_PAGI / TODAY_SORE)
  const existingMap = new Map()
  if (Array.isArray(existingSnapData.items)) {
    existingSnapData.items.forEach((it) => existingMap.set(it.itemId || it.itemCode, it))
  }
  snapshotItems.forEach((it) => {
    const key = it.itemId || it.itemCode
    const prev = existingMap.get(key) || {}
    existingMap.set(key, { ...prev, ...it })
  })

  const snapUpdate = {
    shiftId,
    date: activeDate,
    shift,
    status: 'OPEN',
    updatedAt: nowMs,
    updatedBy: operator,
    items: Array.from(existingMap.values())
  }
  if (newSaldoElektrikAkhir !== null) {
    snapUpdate.saldoElektrikAkhir = newSaldoElektrikAkhir
  }
  if (cashUpdates.length > 0) {
    const curCash = Array.isArray(existingSnapData.uangCash)
      ? existingSnapData.uangCash.map((u) => ({ ...u }))
      : []
    cashUpdates.forEach((cu) => {
      const idx = curCash.findIndex(
        (u) => (cu.row > 0 && Number(u.row) === cu.row) || (cu.nama && String(u.nama) === cu.nama)
      )
      if (idx >= 0) {
        curCash[idx].harga = cu.harga
        if (cu.nama) curCash[idx].nama = cu.nama
      } else {
        curCash.push({
          row: cu.row || 48 + curCash.length,
          urut: curCash.length,
          nama: cu.nama,
          harga: cu.harga
        })
      }
    })
    snapUpdate.uangCash = curCash
  }

  await setDoc(snapRef, snapUpdate, { merge: true })

  // Mirror stok akhir Shift 1 (TODAY_PAGI) -> stok awal Shift 2 (TODAY_SORE) secara instan (+1 read, +1 write)
  if (shiftId === 'TODAY_PAGI' && (snapshotItems.length > 0 || newSaldoElektrikAkhir !== null)) {
    try {
      const soreRef = doc(db, `${basePath}/shift_snapshots/TODAY_SORE`)
      const soreSnap = await getDoc(soreRef)
      const soreData = soreSnap.exists() ? (soreSnap.data() || {}) : {}
      const soreUpdate = {
        shiftId: 'TODAY_SORE',
        shift: 'SORE',
        date: soreData.date ? String(soreData.date) : activeDate,
        status: soreData.status || 'OPEN',
        updatedAt: nowMs,
        updatedBy: operator
      }

      if (snapshotItems.length > 0) {
        const soreMap = new Map()
        const soreNameToKey = new Map()
        if (Array.isArray(soreData.items)) {
          soreData.items.forEach((it) => {
            const key = it.itemId || it.itemCode
            if (!key) return
            soreMap.set(key, { ...it })
            const normName = String(it.itemName || '').trim().toLowerCase()
            if (normName) soreNameToKey.set(normName, key)
          })
        }

        snapshotItems.forEach((it) => {
          const directKey = it.itemId || it.itemCode
          const normName = String(it.itemName || '').trim().toLowerCase()
          const targetKey = soreMap.has(directKey)
            ? directKey
            : (normName && soreNameToKey.has(normName) ? soreNameToKey.get(normName) : directKey)
          const prev = soreMap.get(targetKey)
          const nextAwal = Number(it.physicalStock) || 0

          if (prev) {
            const prevTopup = Number(prev.topupStock) || 0
            const prevSisa = Number(prev.physicalStock) || 0
            soreMap.set(targetKey, {
              ...prev,
              initialStock: nextAwal,
              soldStock: Math.max(0, nextAwal + prevTopup - prevSisa)
            })
          } else {
            soreMap.set(targetKey, {
              itemId: it.itemId,
              itemCode: it.itemCode,
              itemName: it.itemName,
              category: it.category,
              subCategory: it.subCategory,
              initialStock: nextAwal,
              topupStock: 0,
              physicalStock: nextAwal,
              soldStock: 0,
              unitPrice: it.unitPrice
            })
          }
        })

        soreUpdate.items = Array.from(soreMap.values())
      }

      if (newSaldoElektrikAkhir !== null) {
        soreUpdate.saldoElektrikAwal = newSaldoElektrikAkhir
      }

      await setDoc(soreRef, soreUpdate, { merge: true })
    } catch (mirrorErr) {
      console.warn('Gagal mirror stok akhir Shift 1 ke stok awal Shift 2:', mirrorErr)
    }
  }

  return {
    success: true,
    msg: `${items.length} Data Berhasil Diupdate (Firestore)!`,
    _clientAction: 'REFRESH_CACHE'
  }
}

export async function firestoreSaveStockComment(payload) {
  const resellerCode = getResellerCode(payload)
  if (!resellerCode) return { success: false, msg: 'Kode reseller belum diatur.' }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  const itemName = String(payload?.produk || payload?.nama || '').trim()
  const itemCode = String(payload?.itemCode || itemName).trim()
  const fieldRaw = String(payload?.tipeMasalah || payload?.tipe || payload?.komentar || 'awal').toLowerCase()
  const isTopup = fieldRaw.includes('topup')
  const commentId = String(
    payload?.row ||
      payload?.baris ||
      payload?.id ||
      makeDocId('cmt', `${shiftId}_${itemCode}_${isTopup ? 'topup' : 'awal'}`)
  ).trim()
  const reportedValue = Number(String(payload?.nilaiBaru ?? payload?.komentar ?? '').replace(/[^\d-]/g, '')) || 0
  const commentText = payload?.komentar
    ? String(payload.komentar)
    : `Lapor ${payload?.tipeMasalah || (isTopup ? 'Topup' : 'Awal')}: ${reportedValue} (Sys:${payload?.nilaiLama ?? 0})`
  const nowMs = Date.now()
  const snapRef = doc(db, `resellers/${resellerCode}/shift_snapshots/${shiftId}`)
  const snapDoc = await getDoc(snapRef)
  const activeDate = (snapDoc.exists() && snapDoc.data()?.date) ? String(snapDoc.data().date) : getTodayDateStr()

  await setDoc(
    doc(db, `resellers/${resellerCode}/stock_comments/${commentId}`),
    {
      id: commentId,
      date: activeDate,
      shift,
      shiftId,
      itemCode,
      itemName,
      correctionField: isTopup ? 'TOPUP_STOCK' : 'INITIAL_STOCK',
      reportedValue,
      comment: commentText,
      operator: String(payload?.user || localStorage.getItem('USER_NAME') || ''),
      createdAt: nowMs
    },
    { merge: true }
  )
  await setDoc(snapRef, { commentsUpdatedAt: nowMs }, { merge: true })

  return { success: true, msg: 'Laporan berhasil disimpan ke Firestore!', data: { row: commentId } }
}

export async function firestoreDeleteStockComment(payload) {
  const resellerCode = getResellerCode(payload)
  const commentId = String(payload?.row || payload?.baris || payload?.id || '').trim()
  if (!resellerCode || !commentId) return { success: false, msg: 'ID laporan tidak valid.' }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  const nowMs = Date.now()
  await deleteDoc(doc(db, `resellers/${resellerCode}/stock_comments/${commentId}`))
  await setDoc(doc(db, `resellers/${resellerCode}/shift_snapshots/${shiftId}`), { commentsUpdatedAt: nowMs }, { merge: true })
  return { success: true, msg: 'Laporan berhasil dihapus dari Firestore!' }
}

export async function firestoreBatchTambahPengeluaran(payload) {
  const resellerCode = getResellerCode(payload)
  if (!resellerCode) {
    return { success: false, msg: 'Kode reseller belum diatur untuk Firestore.' }
  }
  const expenses = Array.isArray(payload?.expenses) ? payload.expenses : []
  if (expenses.length === 0) {
    return { success: false, msg: 'Tidak ada pengeluaran untuk disimpan.' }
  }

  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  const operator = String(payload?.user || localStorage.getItem('USER_NAME') || 'Kasir')
  const today = getTodayDateStr()
  const snapRef = doc(db, `resellers/${resellerCode}/shift_snapshots/${shiftId}`)
  const snapDoc = await getDoc(snapRef)
  const activeDate = (snapDoc.exists() && snapDoc.data()?.date) ? String(snapDoc.data().date) : today
  const nowMs = Date.now()
  const nowTime = new Date(nowMs).toTimeString().slice(0, 5)
  const batch = writeBatch(db)

  expenses.forEach((exp, idx) => {
    const id = `EXP_${nowMs}_${idx}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`
    const amount = Number(exp.nominal ?? exp.amount) || 0
    const note = String(exp.ket ?? exp.note ?? '').trim()
    batch.set(doc(db, `resellers/${resellerCode}/expenses/${id}`), {
      id,
      category: 'Biaya Operasional',
      amount,
      note,
      attachmentName: null,
      timeString: nowTime,
      date: activeDate,
      shift,
      shiftId,
      operator,
      createdAt: nowMs + idx
    })
  })

  await batch.commit()
  await setDoc(snapRef, { expensesUpdatedAt: nowMs }, { merge: true })
  return { success: true, msg: `${expenses.length} pengeluaran berhasil disimpan ke Firestore!` }
}

export async function firestoreEditPengeluaran(payload) {
  const resellerCode = getResellerCode(payload)
  const expId = String(payload?.row || payload?.id || '').trim()
  if (!resellerCode || !expId) {
    return { success: false, msg: 'ID pengeluaran tidak valid.' }
  }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  const amount = Number(payload?.nominal ?? payload?.amount) || 0
  const note = String(payload?.ket ?? payload?.note ?? '').trim()
  const nowMs = Date.now()

  await setDoc(
    doc(db, `resellers/${resellerCode}/expenses/${expId}`),
    {
      amount,
      note,
      updatedAt: nowMs
    },
    { merge: true }
  )
  await setDoc(doc(db, `resellers/${resellerCode}/shift_snapshots/${shiftId}`), { expensesUpdatedAt: nowMs }, { merge: true })
  return { success: true, msg: 'Pengeluaran berhasil diperbarui di Firestore!' }
}

export async function firestoreHapusPengeluaran(payload) {
  const resellerCode = getResellerCode(payload)
  const expId = String(payload?.row || payload?.id || '').trim()
  if (!resellerCode || !expId) {
    return { success: false, msg: 'ID pengeluaran tidak valid.' }
  }
  const shift = normalizeShift(payload?.shift || localStorage.getItem('USER_SHIFT'))
  const shiftId = getShiftId(shift)
  await deleteDoc(doc(db, `resellers/${resellerCode}/expenses/${expId}`))
  await setDoc(doc(db, `resellers/${resellerCode}/shift_snapshots/${shiftId}`), { expensesUpdatedAt: Date.now() }, { merge: true })
  return { success: true, msg: 'Pengeluaran berhasil dihapus dari Firestore!' }
}
