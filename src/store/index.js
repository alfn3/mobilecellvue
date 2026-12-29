import { reactive, computed } from 'vue'

const getStoredJSON = (key, fallback) => {
  try {
    const item = localStorage.getItem(key)
    return item ? JSON.parse(item) : fallback
  } catch (e) {
    return fallback
  }
}

export const store = reactive({
  user: {
    name: localStorage.getItem('USER_NAME') || 'Guest',
    store: localStorage.getItem('STORE_NAME') || '',
    shift: localStorage.getItem('USER_SHIFT') || '',
    email: localStorage.getItem('USER_EMAIL') || '',
    resellerCode: localStorage.getItem('RESELLER_CODE') || ''
  },
  status: {
    isAbsen: localStorage.getItem('IS_ABSEN') === 'true',
    jamMasuk: localStorage.getItem('JAM_MASUK') || '-'
  },
  dashboardCache: getStoredJSON('DASHBOARD_CACHE', null),
  stockCache: getStoredJSON('STOCK_CACHE', []),
  unsavedChanges: getStoredJSON('UNSAVED_CHANGES', {}),
  
  // Actions
  setUser(user) {
    this.user.name = user.nama || user.name || 'Guest';
    this.user.store = user.konter || user.store || '';
    this.user.shift = user.shift || '';
    this.user.email = user.email || '';
    this.user.resellerCode = String(user.kodeReseller || user.resellerCode || '').trim().toUpperCase();
    
    localStorage.setItem('USER_NAME', this.user.name);
    localStorage.setItem('STORE_NAME', this.user.store);
    localStorage.setItem('USER_SHIFT', this.user.shift);
    localStorage.setItem('USER_EMAIL', this.user.email);
    if (this.user.resellerCode) {
      localStorage.setItem('RESELLER_CODE', this.user.resellerCode);
    } else {
      localStorage.removeItem('RESELLER_CODE');
    }
    localStorage.setItem('LOGIN_DATE', new Date().toDateString());
  },
  
  setStatus(status) {
    this.status.isAbsen = status.sudahMasuk !== undefined ? status.sudahMasuk : status.isAbsen;
    this.status.jamMasuk = status.jamMasuk || '-';
    
    localStorage.setItem('IS_ABSEN', this.status.isAbsen ? 'true' : 'false');
    localStorage.setItem('JAM_MASUK', this.status.jamMasuk);
  },
  
  setDashboardCache(data) {
    this.dashboardCache = data;
    localStorage.setItem('DASHBOARD_CACHE', JSON.stringify(data));
  },

  setStockCache(stocks) {
    this.stockCache = stocks;
    localStorage.setItem('STOCK_CACHE', JSON.stringify(stocks));
  },
  
  updateStockValue(key, value) {
    this.unsavedChanges[key] = value;
    localStorage.setItem('UNSAVED_CHANGES', JSON.stringify(this.unsavedChanges));
  },
  
  removeUnsavedChange(key) {
    delete this.unsavedChanges[key];
    localStorage.setItem('UNSAVED_CHANGES', JSON.stringify(this.unsavedChanges));
  },
  
  clearUnsavedChanges() {
    this.unsavedChanges = {};
    localStorage.removeItem('UNSAVED_CHANGES');
  },
  
  logout() {
    this.user = { name: 'Guest', store: '', shift: '', email: '', resellerCode: '' };
    this.status = { isAbsen: false, jamMasuk: '-' };
    this.stockCache = [];
    this.dashboardCache = null;
    this.unsavedChanges = {};
    
    localStorage.removeItem('UNSAVED_CHANGES');
    localStorage.removeItem('STOCK_CACHE');
    localStorage.removeItem('DASHBOARD_CACHE');
    localStorage.removeItem('USER_NAME');
    localStorage.removeItem('STORE_NAME');
    localStorage.removeItem('USER_SHIFT');
    localStorage.removeItem('USER_EMAIL');
    localStorage.removeItem('RESELLER_CODE');
    localStorage.removeItem('IS_ABSEN');
    localStorage.removeItem('JAM_MASUK');
    localStorage.removeItem('LOGIN_DATE');
    
    // ✅ Clear pendingExpenses juga
    try {
      localStorage.removeItem('PENDING_EXPENSES');
    } catch (e) {}
  }
})

// Computed properties for easy changes tracking
export const changedKeys = computed(() => {
  return Object.keys(store.unsavedChanges);
})
