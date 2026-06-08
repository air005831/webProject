import { createClient } from '@supabase/supabase-js';

let supabaseInstance = null;
let currentUrl = '';
let currentKey = '';

/**
 * 取得當前 Supabase 連線設定（優先讀取 LocalStorage，其次為 .env 環境變數）
 */
export function getSupabaseConfig() {
    const saved = localStorage.getItem('glowcal_settings');
    let url = import.meta.env.VITE_SUPABASE_URL || '';
    let key = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed.supabaseUrl) url = parsed.supabaseUrl;
            if (parsed.supabaseAnonKey) key = parsed.supabaseAnonKey;
        } catch (e) {
            console.error('解析本地儲存的 Supabase 設定失敗', e);
        }
    }

    return { url: url.trim(), anonKey: key.trim() };
}

/**
 * 獲取已初始化的 Supabase 客戶端單例。
 * 若連線金鑰變更，將自動重載並建立新客戶端。
 */
export function getSupabase() {
    const { url, anonKey } = getSupabaseConfig();

    if (!url || !anonKey) {
        supabaseInstance = null;
        currentUrl = '';
        currentKey = '';
        return null;
    }

    // 若金鑰未改變，直接回傳既有實例
    if (supabaseInstance && url === currentUrl && anonKey === currentKey) {
        return supabaseInstance;
    }

    try {
        currentUrl = url;
        currentKey = anonKey;
        supabaseInstance = createClient(url, anonKey, {
            auth: {
                persistSession: false // 個人純數據記錄，免去認證狀態干擾
            }
        });
        return supabaseInstance;
    } catch (e) {
        console.error('初始化 Supabase 連線失敗', e);
        return null;
    }
}
