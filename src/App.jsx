import React, { useState, useEffect, useRef } from 'react';
import { 
  Activity, 
  Calendar, 
  Settings as SettingsIcon, 
  Plus, 
  Camera, 
  RotateCcw, 
  Eye, 
  EyeOff, 
  Download, 
  Upload, 
  Trash2, 
  Check, 
  AlertTriangle, 
  ChevronRight,
  RefreshCw
} from 'lucide-react';
import { getSupabase, getSupabaseConfig } from './utils/supabaseClient';
import { compressImage } from './utils/imageCompressor';

export default function App() {
  // ==========================================================================
  // 1. 全局狀態宣告
  // ==========================================================================
  const [activePanel, setActivePanel] = useState('panel-dashboard');
  const [activeDate, setActiveDate] = useState(getLocalDateString(new Date()));
  const [logs, setLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [supabaseConnected, setSupabaseConnected] = useState(false);
  
  // 設定狀態
  const [settings, setSettings] = useState({
    apiKey: '',
    model: 'google/gemini-2.5-flash:free',
    customModel: '',
    supabaseUrl: '',
    supabaseAnonKey: '',
    targetCal: 2000,
    pPercent: 20,
    cPercent: 50,
    fPercent: 30
  });

  const [showApiKey, setShowApiKey] = useState(false);
  const [showSupabaseKey, setShowSupabaseKey] = useState(false);

  // Modal (AI 分析) 狀態
  const [modalOpen, setModalOpen] = useState(false);
  const [modalState, setModalState] = useState('idle'); // 'idle' | 'loading' | 'editing'
  const [currentMealType, setCurrentMealType] = useState(null);
  const [editingLogId, setEditingLogId] = useState(null);
  const [loadingSteps, setLoadingSteps] = useState({
    compress: 'pending', // 'pending' | 'active' | 'success'
    send: 'pending',
    ai: 'pending'
  });
  
  const [scannedImagePreview, setScannedImagePreview] = useState('');
  const [activeImageBlob, setActiveImageBlob] = useState(null);
  const [activeImageDataUrl, setActiveImageDataUrl] = useState(null);

  // AI 識別結果/表單狀態
  const [formValues, setFormValues] = useState({
    foodName: '',
    weight: 0,
    calories: 0,
    protein: 0,
    carbs: 0,
    fat: 0,
    aiNotes: ''
  });

  // Toast 提示狀態
  const [toast, setToast] = useState({ show: false, message: '' });
  const fileInputRef = useRef(null);
  const importFileInputRef = useRef(null);

  // ==========================================================================
  // 2. 生命週期與資料讀取 (Effects)
  // ==========================================================================
  
  // 初始化載入 LocalStorage 設定
  useEffect(() => {
    const saved = localStorage.getItem('glowcal_settings');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setSettings(prev => ({ ...prev, ...parsed }));
      } catch (e) {
        console.error('載入設定失敗，還原預設值', e);
      }
    }
  }, []);

  // 監聽設定變更並儲存至 LocalStorage，同時重連 Supabase
  useEffect(() => {
    if (settings.apiKey !== undefined) { // 避免初始渲染覆蓋
      localStorage.setItem('glowcal_settings', JSON.stringify(settings));
    }
    
    // 檢查 Supabase 是否有配置
    const client = getSupabase();
    setSupabaseConnected(!!client);
  }, [settings]);

  // 監聽日期變更，抓取對應日誌
  useEffect(() => {
    fetchLogsForActiveDate();
  }, [activeDate, supabaseConnected]);

  // 取得特定日期的所有日誌
  async function fetchLogsForActiveDate() {
    const client = getSupabase();
    if (!client) {
      setLogs([]);
      return;
    }

    setLoadingLogs(true);
    try {
      const { data, error } = await client
        .from('meal_logs')
        .select('*')
        .eq('date', activeDate)
        .order('created_at', { ascending: true });

      if (error) throw error;
      setLogs(data || []);
    } catch (e) {
      console.error('從 Supabase 抓取飲食日誌失敗', e);
      showToastNotification('雲端資料庫讀取失敗，請檢查設定！');
    } finally {
      setLoadingLogs(false);
    }
  }

  // ==========================================================================
  // 3. 通用輔助函式
  // ==========================================================================
  
  // 日期格式化：將 Date 轉換成 YYYY-MM-DD
  function getLocalDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // 將 YYYY-MM-DD 轉成中文字串 "2026 年 6 月 2 日"
  function formatChineseDate(dateStr) {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[0]} 年 ${parseInt(parts[1])} 月 ${parseInt(parts[2])} 日`;
  }

  // 顯示提示訊息 (Toast)
  function showToastNotification(message) {
    setToast({ show: true, message });
    if (window.toastTimeout) clearTimeout(window.toastTimeout);
    window.toastTimeout = setTimeout(() => {
      setToast({ show: false, message: '' });
    }, 3000);
  }

  function getMealChineseName(type) {
    const dict = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '點心' };
    return dict[type] || type;
  }

  // ==========================================================================
  // 4. AI 拍照分析與 OpenRouter 連線邏輯
  // ==========================================================================

  // 呼叫 OpenRouter
  async function callOpenRouterVisionAPI(base64DataUrl) {
    if (!settings.apiKey) {
      throw new Error('請先在設定面板輸入您的 OpenRouter API 金鑰！');
    }

    const matches = base64DataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
    if (!matches || matches.length < 3) {
      throw new Error('解析照片失敗，格式無效');
    }
    const mimeType = matches[1];
    const base64Data = matches[2];

    const modelName = settings.model === 'custom' 
      ? settings.customModel 
      : settings.model;

    const systemPrompt = `You are an expert personal nutritionist. Analyze the food photo provided.
You MUST estimate the food contents, weight in grams, total calories (kcal), and macronutrients (protein, carbs, fat in grams).
Respond ONLY with a valid JSON object in traditional Chinese (zh-TW). 
Do NOT wrap the output in markdown code blocks (e.g. \`\`\`json). Just return the raw JSON string.

The JSON schema must be exactly:
{
  "foodName": "食物名稱與簡述 (例如: 煎雞排便當配炒青菜)",
  "weight": estimated_total_weight_in_grams(integer),
  "calories": estimated_calories_in_kcal(integer),
  "protein": estimated_protein_in_grams(float/number),
  "carbs": estimated_carbs_in_grams(float/number),
  "fat": estimated_fat_in_grams(float/number),
  "aiNotes": "一段中肯的健康點評，包括優缺點與今天飲食建議 (30-80字)"
}`;

    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${settings.apiKey}`,
      'HTTP-Referer': window.location.origin || 'http://localhost:3000',
      'X-Title': 'GlowCal AI Calorie Tracker'
    };

    const requestBody = {
      model: modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze the food in this picture and output the requested JSON object.' },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${base64Data}`
              }
            }
          ]
        }
      ],
      temperature: 0.1
    };

    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error('OpenRouter API 錯誤回應:', errText);
      let errMsg = `API 連線失敗 (${response.status})`;
      try {
        const errJson = JSON.parse(errText);
        if (errJson.error && errJson.error.message) {
          errMsg = errJson.error.message;
        }
      } catch(e) {}
      throw new Error(errMsg);
    }

    const data = await response.json();
    if (!data.choices || data.choices.length === 0) {
      throw new Error('AI 未返回任何結果。');
    }

    let aiResultText = data.choices[0].message.content.trim();
    
    if (aiResultText.includes('```')) {
      const jsonMatch = aiResultText.match(/```(?:json)?\s*([\s\S]+?)\s*```/);
      if (jsonMatch && jsonMatch[1]) {
        aiResultText = jsonMatch[1].trim();
      }
    }

    try {
      const nutritionData = JSON.parse(aiResultText);
      return {
        foodName: String(nutritionData.foodName || '未知食物'),
        weight: Math.round(Number(nutritionData.weight) || 0),
        calories: Math.round(Number(nutritionData.calories) || 0),
        protein: parseFloat(Number(nutritionData.protein).toFixed(1)) || 0,
        carbs: parseFloat(Number(nutritionData.carbs).toFixed(1)) || 0,
        fat: parseFloat(Number(nutritionData.fat).toFixed(1)) || 0,
        aiNotes: String(nutritionData.aiNotes || 'AI 解析成功，請確認數據')
      };
    } catch (e) {
      console.error('AI 回傳 JSON 解析失敗', aiResultText, e);
      throw new Error('AI 返回的格式不正確，請再試一次或手動輸入！');
    }
  }

  // 點擊四大餐點卡片 -> 開啟拍照/檔案選取
  function handleMealCardClick(mealType) {
    if (!supabaseConnected) {
      showToastNotification('請先在設定面板中配置您的 Supabase 連線資訊！');
      setActivePanel('panel-settings');
      return;
    }
    if (!settings.apiKey) {
      showToastNotification('請先在設定面板中配置您的 OpenRouter API 金鑰！');
      setActivePanel('panel-settings');
      return;
    }

    setCurrentMealType(mealType);
    setEditingLogId(null);
    setActiveImageBlob(null);
    setActiveImageDataUrl(null);
    setScannedImagePreview('');
    setModalState('idle');
    setModalOpen(true);

    // 觸發隱藏的相機上傳 input
    setTimeout(() => {
      if (fileInputRef.current) fileInputRef.current.click();
    }, 100);
  }

  // 選取照片後的處理流程
  async function handleFileChange(e) {
    if (!e.target.files || e.target.files.length === 0) {
      closeAnalyzerModal();
      return;
    }

    const file = e.target.files[0];
    setModalState('loading');
    setScannedImagePreview(URL.createObjectURL(file));
    
    // 初始化加載步驟
    setLoadingSteps({
      compress: 'active',
      send: 'pending',
      ai: 'pending'
    });

    try {
      // 1. 壓縮圖片
      const compressed = await compressImage(file);
      setActiveImageBlob(compressed.blob);
      setActiveImageDataUrl(compressed.dataUrl);
      setScannedImagePreview(compressed.dataUrl); // 更新預覽為輕量圖

      setLoadingSteps(prev => ({ ...prev, compress: 'success', send: 'active' }));
      
      // 2. 開啟連接
      await new Promise(r => setTimeout(r, 400));
      setLoadingSteps(prev => ({ ...prev, send: 'success', ai: 'active' }));

      // 3. 呼叫 OpenRouter 視覺分析
      const aiResult = await callOpenRouterVisionAPI(compressed.dataUrl);
      setLoadingSteps(prev => ({ ...prev, ai: 'success' }));

      // 4. 將結果填入表單值中，並切換至編輯狀態
      setFormValues(aiResult);
      setModalState('editing');

    } catch (err) {
      console.error('AI 辨識過程發生異常', err);
      showToastNotification(err.message || 'AI 辨識失敗，請重試！');
      closeAnalyzerModal();
    } finally {
      e.target.value = ''; // 清空欄位
    }
  }

  // 關閉分析視窗
  function closeAnalyzerModal() {
    setModalOpen(false);
    setModalState('idle');
    setEditingLogId(null);
    setActiveImageBlob(null);
    setActiveImageDataUrl(null);
    setScannedImagePreview('');
  }

  // ==========================================================================
  // 5. 資料庫儲存與刪除 (Supabase operations)
  // ==========================================================================

  // 儲存或更新日誌 (包括上傳照片到 Supabase Storage)
  async function handleSaveLog() {
    if (!formValues.foodName) {
      showToastNotification('請輸入食物名稱');
      return;
    }

    const client = getSupabase();
    if (!client) {
      showToastNotification('資料庫連線中斷，請重新檢查設定！');
      return;
    }

    showToastNotification('正在儲存雲端資料...');

    try {
      let finalImageUrl = null;

      // 如果有新的圖片要上傳
      if (activeImageBlob) {
        const fileExt = 'jpg';
        const fileName = `${Date.now()}_${currentMealType}.${fileExt}`;
        const filePath = `${fileName}`;

        // 上傳至 Supabase Storage bucket: 'food-photos'
        const { data: uploadData, error: uploadError } = await client.storage
          .from('food-photos')
          .upload(filePath, activeImageBlob, {
            contentType: 'image/jpeg',
            upsert: true
          });

        if (uploadError) {
          console.error('照片上傳至 Supabase 儲存桶失敗', uploadError);
          throw new Error('照片儲存雲端失敗，請確保 Supabase 中已建立名為 "food-photos" 的公開儲存桶！');
        }

        // 獲取公開訪問網址
        const { data: urlData } = client.storage
          .from('food-photos')
          .getPublicUrl(filePath);

        finalImageUrl = urlData.publicUrl;
      }

      const isEdit = !!editingLogId;
      
      const payload = {
        date: activeDate,
        meal_type: currentMealType,
        food_name: formValues.foodName,
        calories: Math.round(Number(formValues.calories)) || 0,
        weight: Math.round(Number(formValues.weight)) || 0,
        protein: parseFloat(Number(formValues.protein).toFixed(1)) || 0.0,
        carbs: parseFloat(Number(formValues.carbs).toFixed(1)) || 0.0,
        fat: parseFloat(Number(formValues.fat).toFixed(1)) || 0.0,
        ai_notes: formValues.aiNotes
      };

      if (finalImageUrl) {
        payload.image_url = finalImageUrl;
      }

      if (isEdit) {
        // 更新既有日誌
        const { error } = await client
          .from('meal_logs')
          .update(payload)
          .eq('id', editingLogId);

        if (error) throw error;
        showToastNotification('飲食紀錄已成功修改！');
      } else {
        // 新增日誌
        const { error } = await client
          .from('meal_logs')
          .insert([payload]);

        if (error) throw error;
        showToastNotification('熱量紀錄已成功同步至雲端！');
      }

      closeAnalyzerModal();
      fetchLogsForActiveDate();

    } catch (e) {
      console.error('同步至 Supabase 失敗', e);
      showToastNotification(e.message || '雲端儲存失敗，請重試！');
    }
  }

  // 點擊歷史紀錄卡片 -> 開啟編輯視窗
  function handleHistoryItemClick(log) {
    setEditingLogId(log.id);
    setCurrentMealType(log.meal_type);
    
    // 預載資料到表單
    setFormValues({
      foodName: log.food_name,
      weight: log.weight,
      calories: log.calories,
      protein: log.protein,
      carbs: log.carbs,
      fat: log.fat,
      aiNotes: log.ai_notes || ''
    });

    setScannedImagePreview(log.image_url || '');
    setActiveImageBlob(null);
    setActiveImageDataUrl(null);
    setModalState('editing');
    setModalOpen(true);
  }

  // 刪除飲食紀錄
  async function handleDeleteLog() {
    if (!editingLogId) return;

    if (!confirm('您確定要刪除這筆雲端飲食紀錄嗎？刪除後無法還原。')) {
      return;
    }

    const client = getSupabase();
    if (!client) return;

    try {
      // 1. 嘗試從儲存桶刪除照片 (如果有的話)
      // 由於 image_url 中有檔名，我們可以解析出檔名來刪除
      const currentLog = logs.find(l => l.id === editingLogId) || 
                         (activePanel === 'panel-history' ? await fetchSingleLog(editingLogId) : null);
      
      if (currentLog && currentLog.image_url) {
        const urlParts = currentLog.image_url.split('/public/food-photos/');
        if (urlParts.length > 1) {
          const fileName = urlParts[1];
          await client.storage.from('food-photos').remove([fileName]);
        }
      }

      // 2. 刪除資料庫日誌 row
      const { error } = await client
        .from('meal_logs')
        .delete()
        .eq('id', editingLogId);

      if (error) throw error;

      showToastNotification('飲食日誌已從雲端刪除！');
      closeAnalyzerModal();
      fetchLogsForActiveDate();
      
      // 如果在歷史面板，重載歷史
      if (activePanel === 'panel-history') {
        loadHistoryForDate(activeDate);
      }

    } catch (e) {
      console.error('刪除失敗', e);
      showToastNotification('雲端刪除失敗，請重試！');
    }
  }

  // 輔助函式：當在歷史面板需要抓取單筆 log
  async function fetchSingleLog(id) {
    const client = getSupabase();
    if (!client) return null;
    try {
      const { data } = await client.from('meal_logs').select('*').eq('id', id).single();
      return data;
    } catch (e) {
      return null;
    }
  }

  // 歷史面板查詢
  const [historyLogs, setHistoryLogs] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  async function loadHistoryForDate(dateStr) {
    const client = getSupabase();
    if (!client) return;

    setLoadingHistory(true);
    try {
      const { data, error } = await client
        .from('meal_logs')
        .select('*')
        .eq('date', dateStr)
        .order('created_at', { ascending: true });

      if (error) throw error;
      setHistoryLogs(data || []);
    } catch (e) {
      console.error('讀取歷史失敗', e);
    } finally {
      setLoadingHistory(false);
    }
  }

  // 當歷史面板的日期挑選器變更
  function handleHistoryDateChange(e) {
    const dateStr = e.target.value;
    if (dateStr) {
      setActiveDate(dateStr);
      loadHistoryForDate(dateStr);
    }
  }

  // 當切換到歷史面板時，自動讀取
  useEffect(() => {
    if (activePanel === 'panel-history') {
      loadHistoryForDate(activeDate);
    }
  }, [activePanel, activeDate, supabaseConnected]);

  // ==========================================================================
  // 6. 設定變更控制
  // ==========================================================================
  function handleSettingChange(key, value) {
    setSettings(prev => ({ ...prev, [key]: value }));
  }

  function handleSliderChange(key, val) {
    const intVal = parseInt(val);
    setSettings(prev => {
      const updated = { ...prev, [key]: intVal };
      return updated;
    });
  }

  const macroTotal = settings.pPercent + settings.cPercent + settings.fPercent;

  // ==========================================================================
  // 7. 資料備份與還原 (Import / Export JSON)
  // ==========================================================================
  
  // 匯出所有的 Supabase 資料
  async function handleExportData() {
    const client = getSupabase();
    if (!client) {
      showToastNotification('請先連線至 Supabase 資料庫！');
      return;
    }

    showToastNotification('正在從雲端抓取所有數據以備份...');

    try {
      // 讀取所有飲食日誌 rows
      const { data: logsData, error } = await client
        .from('meal_logs')
        .select('*')
        .order('date', { ascending: false });

      if (error) throw error;

      const backupData = {
        version: 2,
        exportTime: Date.now(),
        settings: {
          targetCal: settings.targetCal,
          pPercent: settings.pPercent,
          cPercent: settings.cPercent,
          fPercent: settings.fPercent
        },
        logs: logsData || []
      };

      // 產生下載 JSON 檔案
      const jsonStr = JSON.stringify(backupData, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      a.download = `glowcal_cloud_backup_${activeDate}.json`;
      document.body.appendChild(a);
      a.click();
      
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      showToastNotification('雲端數據備份成功！');

    } catch (e) {
      console.error('備份匯出失敗', e);
      showToastNotification('備份匯出失敗：' + e.message);
    }
  }

  // 觸發匯入檔案選取
  function triggerImportFileInput() {
    if (!supabaseConnected) {
      showToastNotification('請先配置並連線至 Supabase 雲端資料庫！');
      return;
    }
    if (importFileInputRef.current) importFileInputRef.current.click();
  }

  // 解析備份檔並寫入 Supabase
  async function handleImportFileChange(e) {
    if (!e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];
    const client = getSupabase();

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const backupData = JSON.parse(event.target.result);
        if (!backupData.logs) {
          throw new Error('無效的備份檔案格式');
        }

        if (!confirm(`匯入此備份會將資料新增寫入 Supabase 雲端資料庫（不會清空現有資料），共有 ${backupData.logs.length} 筆紀錄，是否繼續？`)) {
          return;
        }

        showToastNotification('正在同步匯入資料至雲端資料庫，請稍候...');

        // 整理要寫入的 logs 欄位（排除原本的 uuid 讓 supabase 生成新的 uuid，以免衝突）
        const logsToInsert = backupData.logs.map(log => ({
          date: log.date,
          meal_type: log.meal_type || log.mealType,
          food_name: log.food_name || log.foodName,
          calories: log.calories,
          weight: log.weight,
          protein: log.protein,
          carbs: log.carbs,
          fat: log.fat,
          ai_notes: log.ai_notes || log.aiNotes || '',
          image_url: log.image_url || log.imageUrl || null
        }));

        // 分批插入（每批 50 筆）避免 payload 過大
        const batchSize = 50;
        for (let i = 0; i < logsToInsert.length; i += batchSize) {
          const batch = logsToInsert.slice(i, i + batchSize);
          const { error } = await client.from('meal_logs').insert(batch);
          if (error) throw error;
        }

        showToastNotification('備份資料成功還原並同步至雲端！');
        fetchLogsForActiveDate();
        if (activePanel === 'panel-history') {
          loadHistoryForDate(activeDate);
        }

      } catch (err) {
        console.error('資料匯入雲端失敗', err);
        showToastNotification('資料還原失敗，請確保 JSON 格式正確！');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  }

  // 清除雲端與本地所有數據
  async function handleClearAllData() {
    const client = getSupabase();
    if (!client) return;

    if (!confirm('⚠️ 警告：這將會完全清空您 Supabase 雲端資料庫上的「所有飲食紀錄」，且無法還原！\n您確定要刪除所有雲端紀錄嗎？')) {
      return;
    }

    showToastNotification('正在清除雲端資料庫...');

    try {
      // 1. 刪除所有 logs rows (利用 RLS 無過濾條件來全部刪除，在無限制政策下可用)
      const { error } = await client
        .from('meal_logs')
        .delete()
        .neq('food_name', ''); // 刪除所有 food_name 不為空的 rows

      if (error) throw error;

      // 2. 清除本機 LocalStorage
      localStorage.removeItem('glowcal_settings');
      setSettings({
        apiKey: '',
        model: 'google/gemini-2.5-flash:free',
        customModel: '',
        supabaseUrl: '',
        supabaseAnonKey: '',
        targetCal: 2000,
        pPercent: 20,
        cPercent: 50,
        fPercent: 30
      });

      showToastNotification('所有雲端紀錄與本地設定已完全清空！');
      setLogs([]);
      setHistoryLogs([]);

    } catch (e) {
      console.error('清除數據失敗', e);
      showToastNotification('清除雲端資料失敗，請重試！');
    }
  }

  // ==========================================================================
  // 8. 儀表板數據運算與 SVG 計算
  // ==========================================================================
  
  let consumedCal = 0;
  let consumedP = 0;
  let consumedC = 0;
  let consumedF = 0;

  const mealsData = {
    breakfast: { calories: 0, items: [] },
    lunch: { calories: 0, items: [] },
    dinner: { calories: 0, items: [] },
    snack: { calories: 0, items: [] }
  };

  logs.forEach(log => {
    consumedCal += log.calories;
    consumedP += Number(log.protein) || 0;
    consumedC += Number(log.carbs) || 0;
    consumedF += Number(log.fat) || 0;

    const type = log.meal_type;
    if (mealsData[type]) {
      mealsData[type].calories += log.calories;
      mealsData[type].items.push(log);
    }
  });

  const remainingCal = Math.max(0, settings.targetCal - consumedCal);
  
  // 蛋白質 4kcal/g, 碳水 4kcal/g, 脂肪 9kcal/g
  const targetP = Math.round((settings.targetCal * (settings.pPercent / 100)) / 4);
  const targetC = Math.round((settings.targetCal * (settings.cPercent / 100)) / 4);
  const targetF = Math.round((settings.targetCal * (settings.fPercent / 100)) / 9);

  const percentP = Math.min(100, Math.round((consumedP / targetP) * 100)) || 0;
  const percentC = Math.min(100, Math.round((consumedC / targetC) * 100)) || 0;
  const percentF = Math.min(100, Math.round((consumedF / targetF) * 100)) || 0;

  // SVG 圓環 Progressoffset
  const radius = 52;
  const circumference = 2 * Math.PI * radius; // 326.72
  const progressPercent = Math.min(1, consumedCal / settings.targetCal);
  const strokeDashoffset = circumference - (progressPercent * circumference);

  // 歷史餐點加總計算
  let historyTotalCal = 0;
  let historyP = 0;
  let historyC = 0;
  let historyF = 0;

  historyLogs.forEach(l => {
    historyTotalCal += l.calories;
    historyP += Number(l.protein) || 0;
    historyC += Number(l.carbs) || 0;
    historyF += Number(l.fat) || 0;
  });

  // ==========================================================================
  // 9. 渲染頁面 Layout
  // ==========================================================================
  return (
    <>
      {/* 炫彩背景光源 */}
      <div className="bg-glow bg-glow-1"></div>
      <div className="bg-glow bg-glow-2"></div>

      <div className="app-container">
        
        {/* 頂部導航欄 */}
        <header className="app-header">
          <div className="logo-area">
            <span className="logo-icon">🔥</span>
            <div className="logo-text">
              <h1>GlowCal AI</h1>
              <p>React + Supabase 雲端版</p>
            </div>
          </div>
          <div className="header-action">
            <span 
              className="date-badge" 
              onClick={() => {
                const newDate = prompt("請輸入要切換的日期 (格式: YYYY-MM-DD):", activeDate);
                if (newDate && /^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
                  setActiveDate(newDate);
                }
              }}
            >
              📅 {formatChineseDate(activeDate)}
            </span>
          </div>
        </header>

        {/* 主內容區域 */}
        <main className="app-main">
          
          {/* ────────────────────────────────────────────────────────── */}
          {/* 面板 1：儀表板 (Dashboard) */}
          {/* ────────────────────────────────────────────────────────── */}
          <section id="panel-dashboard" className={`app-panel ${activePanel === 'panel-dashboard' ? 'active' : ''}`}>
            
            {/* Supabase 未配置的警告引導 */}
            {!supabaseConnected && (
              <div className="alert-card">
                <h4><AlertTriangle size={18} /> 尚未啟用雲端同步資料庫</h4>
                <p>目前系統尚未偵測到您的 Supabase 連線資訊。若要啟動手機與電腦間的同步功能、以及儲存食物照片，請立即點擊下方按鈕配置您的免費 Supabase 帳號。</p>
                <button className="btn-link" onClick={() => setActivePanel('panel-settings')}>
                  立即去設定 Supabase 連線 ➡️
                </button>
              </div>
            )}

            {/* 卡路里圓環摘要卡 */}
            <div className="glass-card calorie-summary-card">
              <div className="circle-progress-container">
                <svg className="circle-progress" viewBox="0 0 120 120">
                  <circle className="circle-bg" cx="60" cy="60" r={52} />
                  <circle 
                    className="circle-bar" 
                    cx="60" 
                    cy="60" 
                    r={52} 
                    style={{
                      strokeDasharray: circumference,
                      strokeDashoffset: strokeDashoffset
                    }}
                  />
                </svg>
                <div className="circle-inner-text">
                  <span className="calorie-label">剩餘</span>
                  <span className="calorie-value">{remainingCal.toLocaleString()}</span>
                  <span className="calorie-unit">kcal</span>
                </div>
              </div>

              <div className="calorie-details">
                <div className="calorie-detail-item">
                  <span className="detail-label">目標</span>
                  <span className="detail-value">{settings.targetCal.toLocaleString()}</span>
                  <span className="detail-unit">kcal</span>
                </div>
                <div className="calorie-divider"></div>
                <div className="calorie-detail-item">
                  <span className="detail-label">已攝取</span>
                  <span className="detail-value text-glow-orange">{consumedCal.toLocaleString()}</span>
                  <span className="detail-unit">kcal</span>
                </div>
              </div>

              {/* 三大營養素進度條 */}
              <div className="macros-container">
                <div className="macro-bar-item">
                  <div className="macro-header">
                    <span className="macro-name">🍗 蛋白質</span>
                    <span className="macro-value">{Math.round(consumedP)}g / {targetP}g</span>
                  </div>
                  <div className="macro-track">
                    <div className="macro-fill bg-protein" style={{ width: `${percentP}%` }}></div>
                  </div>
                </div>
                <div className="macro-bar-item">
                  <div className="macro-header">
                    <span className="macro-name">🍞 碳水化合物</span>
                    <span className="macro-value">{Math.round(consumedC)}g / {targetC}g</span>
                  </div>
                  <div className="macro-track">
                    <div className="macro-fill bg-carbs" style={{ width: `${percentC}%` }}></div>
                  </div>
                </div>
                <div className="macro-bar-item">
                  <div className="macro-header">
                    <span className="macro-name">🥑 脂肪</span>
                    <span className="macro-value">{Math.round(consumedF)}g / {targetF}g</span>
                  </div>
                  <div className="macro-track">
                    <div className="macro-fill bg-fat" style={{ width: `${percentF}%` }}></div>
                  </div>
                </div>
              </div>
            </div>

            {/* 四大餐點列表 */}
            <div className="meal-list-section">
              <h2 className="section-title">今日餐點</h2>
              
              {loadingLogs ? (
                <div className="glass-card status-card">
                  <div className="spinner"></div>
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>正在同步雲端日誌...</p>
                </div>
              ) : (
                <div className="meal-grid">
                  {Object.keys(mealsData).map(mealType => {
                    const data = mealsData[mealType];
                    const isEmpty = data.items.length === 0;
                    return (
                      <div 
                        key={mealType} 
                        className="glass-card meal-card" 
                        onClick={() => {
                          if (isEmpty) {
                            handleMealCardClick(mealType);
                          } else {
                            // 若有資料，跳轉至歷史面板以利修改或直接查看該餐點
                            setActivePanel('panel-history');
                          }
                        }}
                      >
                        <div className="meal-card-header">
                          <div className={`meal-type-badge type-${mealType}`}>
                            {mealType === 'breakfast' && '🌅'}
                            {mealType === 'lunch' && '☀️'}
                            {mealType === 'dinner' && '🌙'}
                            {mealType === 'snack' && '🍪'} {getMealChineseName(mealType)}
                          </div>
                          <span className="meal-card-cal">{data.calories} kcal</span>
                        </div>
                        <div className={`meal-card-content ${isEmpty ? 'empty' : ''}`}>
                          {isEmpty ? (
                            <div className="empty-state">
                              <div className="add-icon"><Plus size={14} /></div>
                              <p>拍照分析{getMealChineseName(mealType)}</p>
                            </div>
                          ) : (
                            <>
                              <img 
                                className="food-preview-img" 
                                src={data.items[0].image_url || 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%25%22 height=%22100%25%22 fill=%22%231A2135%22/><text x=%2250%25%22 y=%2250%25%22 dominant-baseline=%22middle%22 text-anchor=%22middle%22 fill=%22%236B7280%22 font-size=%2212%22>無照片</text></svg>'} 
                                alt="食物照片"
                              />
                              <div className="food-preview-overlay">
                                <span className="food-title">{data.items.map(i => i.food_name).join(' + ')}</span>
                                <div className="food-info-pills">
                                  <span className="food-pill">🍗:{Math.round(data.items.reduce((acc, cur) => acc + cur.protein, 0))}g</span>
                                  <span className="food-pill">🍞:{Math.round(data.items.reduce((acc, cur) => acc + cur.carbs, 0))}g</span>
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* ────────────────────────────────────────────────────────── */}
          {/* 面板 2：歷史紀錄 (History) */}
          {/* ────────────────────────────────────────────────────────── */}
          <section id="panel-history" className={`app-panel ${activePanel === 'panel-history' ? 'active' : ''}`}>
            <div className="glass-card history-header-card">
              <h2 className="panel-title">歷史日誌</h2>
              <div className="date-selector-wrapper">
                <input 
                  type="date" 
                  className="glass-input date-picker"
                  value={activeDate}
                  onChange={handleHistoryDateChange}
                />
              </div>
            </div>

            {historyLogs.length > 0 && (
              <div id="history-summary-box" className="glass-card history-summary-card">
                <div className="history-metrics-row">
                  <div className="metric-box">
                    <span className="m-label">卡路里攝取</span>
                    <span className="m-value">{historyTotalCal.toLocaleString()}</span>
                    <span className="m-unit">kcal</span>
                  </div>
                  <div className="metric-box">
                    <span className="m-label">蛋白質</span>
                    <span className="m-value text-protein">{Math.round(historyP)}</span>
                    <span className="m-unit">g</span>
                  </div>
                  <div className="metric-box">
                    <span className="m-label">碳水</span>
                    <span className="m-value text-carbs">{Math.round(historyC)}</span>
                    <span className="m-unit">g</span>
                  </div>
                  <div className="metric-box">
                    <span className="m-label">脂肪</span>
                    <span className="m-value text-fat">{Math.round(historyF)}</span>
                    <span className="m-unit">g</span>
                  </div>
                </div>
              </div>
            )}

            <div className="history-timeline">
              {loadingHistory ? (
                <div className="glass-card status-card">
                  <div className="spinner"></div>
                  <p style={{ fontSize: '12px', color: 'var(--text-muted)' }}>正在載入雲端歷史日誌...</p>
                </div>
              ) : historyLogs.length === 0 ? (
                <div className="history-empty-state">
                  <div className="empty-icon">🍽️</div>
                  <p>此日期尚無任何飲食紀錄</p>
                </div>
              ) : (
                historyLogs.map(log => (
                  <div 
                    key={log.id} 
                    className="glass-card history-item-card"
                    onClick={() => handleHistoryItemClick(log)}
                  >
                    <div className="history-item-img-box">
                      <img 
                        className="history-item-img" 
                        src={log.image_url || 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%25%22 height=%22100%25%22 fill=%22%231B2135%22/></svg>'} 
                        alt="食物照片"
                      />
                    </div>
                    <div className="history-item-detail">
                      <div className="history-item-row-1">
                        <span className="history-item-title">
                          <span className={`meal-type-badge type-${log.meal_type}`} style={{ marginRight: '6px', transform: 'scale(0.85)' }}>
                            {getMealChineseName(log.meal_type)}
                          </span>
                          {log.food_name}
                        </span>
                        <span className="history-item-cal">{log.calories} kcal</span>
                      </div>
                      <p className="history-item-desc">{log.ai_notes}</p>
                      <div className="history-item-macros">
                        <span className="text-protein">P: {log.protein}g</span>
                        <span className="text-carbs">C: {log.carbs}g</span>
                        <span className="text-fat">F: {log.fat}g</span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* ────────────────────────────────────────────────────────── */}
          {/* 面板 3：設定面板 (Settings) */}
          {/* ────────────────────────────────────────────────────────── */}
          <section id="panel-settings" className={`app-panel ${activePanel === 'panel-settings' ? 'active' : ''}`}>
            
            {/* Supabase 雲端資料庫設定 */}
            <div className="glass-card settings-card">
              <h3 className="settings-group-title">⚡ Supabase 雲端同步設定</h3>
              
              <div className="input-group">
                <label className="input-label">Supabase 專案 URL</label>
                <input 
                  type="text" 
                  className="glass-input" 
                  placeholder="https://xxxx.supabase.co"
                  value={settings.supabaseUrl}
                  onChange={(e) => handleSettingChange('supabaseUrl', e.target.value)}
                />
              </div>

              <div className="input-group">
                <label className="input-label">Supabase Anon Public API Key</label>
                <div className="password-input-wrapper">
                  <input 
                    type={showSupabaseKey ? "text" : "password"} 
                    className="glass-input" 
                    placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                    value={settings.supabaseAnonKey}
                    onChange={(e) => handleSettingChange('supabaseAnonKey', e.target.value)}
                  />
                  <button 
                    type="button" 
                    className="btn-icon"
                    onClick={() => setShowSupabaseKey(!showSupabaseKey)}
                  >
                    {showSupabaseKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p className="input-hint">註冊並登入 [supabase.com](https://supabase.com)，新建一個專案，即可在專案設定的 API 欄位中找到此 URL 與金鑰。</p>
              </div>
            </div>

            {/* OpenRouter API 金鑰設定 */}
            <div className="glass-card settings-card">
              <h3 className="settings-group-title">🔑 OpenRouter AI 設定</h3>
              
              <div className="input-group">
                <label className="input-label">OpenRouter API 金鑰</label>
                <div className="password-input-wrapper">
                  <input 
                    type={showApiKey ? "text" : "password"} 
                    className="glass-input" 
                    placeholder="sk-or-v1-..."
                    value={settings.apiKey}
                    onChange={(e) => handleSettingChange('apiKey', e.target.value)}
                  />
                  <button 
                    type="button" 
                    className="btn-icon"
                    onClick={() => setShowApiKey(!showApiKey)}
                  >
                    {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p className="input-hint">金鑰將安全儲存在本機瀏覽器 LocalStorage，絕對不經過第三方伺服器。</p>
              </div>

              <div className="input-group">
                <label className="input-label">視覺辨識模型 (Multimodal Model)</label>
                <select 
                  className="glass-input"
                  value={settings.model}
                  onChange={(e) => handleSettingChange('model', e.target.value)}
                >
                  <option value="google/gemini-2.5-flash:free">google/gemini-2.5-flash:free (免費、極力推薦)</option>
                  <option value="meta-llama/llama-3.2-11b-vision-instruct:free">meta-llama/llama-3.2-11b-vision-instruct:free (免費)</option>
                  <option value="google/gemini-2.5-pro:free">google/gemini-2.5-pro:free (免費、高精準度)</option>
                  <option value="google/gemini-2.5-flash">google/gemini-2.5-flash (付費版，便宜且快速)</option>
                  <option value="openai/gpt-4o-mini">openai/gpt-4o-mini (付費版)</option>
                  <option value="custom">自訂模型 ID</option>
                </select>
              </div>

              {settings.model === 'custom' && (
                <div className="input-group animate-slide-up">
                  <label className="input-label">自訂模型名稱 (ID)</label>
                  <input 
                    type="text" 
                    className="glass-input" 
                    placeholder="例如: qwen/qwen-2-vl-72b-instruct"
                    value={settings.customModel}
                    onChange={(e) => handleSettingChange('customModel', e.target.value)}
                  />
                </div>
              )}
            </div>

            {/* 每日營養目標設定 */}
            <div className="glass-card settings-card">
              <h3 className="settings-group-title">🎯 每日營養目標</h3>
              
              <div className="input-group">
                <label className="input-label">每日卡路里目標 (kcal)</label>
                <input 
                  type="number" 
                  className="glass-input" 
                  min="500" 
                  max="10000"
                  value={settings.targetCal}
                  onChange={(e) => handleSettingChange('targetCal', Math.max(500, parseInt(e.target.value) || 2000))}
                />
              </div>

              <p className="input-label">三大營養素比例 (需加總為 100%)</p>
              <div className="macro-target-sliders">
                <div className="slider-group">
                  <div className="slider-header">
                    <span>🍖 蛋白質比例</span>
                    <span>{settings.pPercent}%</span>
                  </div>
                  <input 
                    type="range" 
                    className="glass-range slider-protein" 
                    min="0" 
                    max="100"
                    value={settings.pPercent}
                    onChange={(e) => handleSliderChange('pPercent', e.target.value)}
                  />
                </div>
                <div className="slider-group">
                  <div className="slider-header">
                    <span>🍞 碳水比例</span>
                    <span>{settings.cPercent}%</span>
                  </div>
                  <input 
                    type="range" 
                    className="glass-range slider-carbs" 
                    min="0" 
                    max="100"
                    value={settings.cPercent}
                    onChange={(e) => handleSliderChange('cPercent', e.target.value)}
                  />
                </div>
                <div className="slider-group">
                  <div className="slider-header">
                    <span>🥑 脂肪比例</span>
                    <span>{settings.fPercent}%</span>
                  </div>
                  <input 
                    type="range" 
                    className="glass-range slider-fat" 
                    min="0" 
                    max="100"
                    value={settings.fPercent}
                    onChange={(e) => handleSliderChange('fPercent', e.target.value)}
                  />
                </div>
              </div>

              {macroTotal !== 100 && (
                <div className="macro-error-msg">
                  ⚠️ 三大營養素比例加總不等於 100%（目前：{macroTotal}%），請調整至 100%！
                </div>
              )}
            </div>

            {/* 資料備份與恢復 */}
            <div className="glass-card settings-card">
              <h3 className="settings-group-title">💾 資料管理與備份 (雲端)</h3>
              <div className="btn-group-row">
                <button className="btn btn-secondary" onClick={handleExportData}>
                  <Download size={14} /> 匯出雲端備份 (JSON)
                </button>
                <button className="btn btn-secondary" onClick={triggerImportFileInput}>
                  <Upload size={14} /> 匯入雲端還原 (JSON)
                </button>
              </div>
              <input 
                type="file" 
                ref={importFileInputRef} 
                accept=".json" 
                className="hidden" 
                onChange={handleImportFileChange}
              />
              <div className="danger-zone">
                <button className="btn btn-danger" onClick={handleClearAllData}>
                  <Trash2 size={14} /> 刪除雲端與本地所有紀錄
                </button>
              </div>
            </div>
          </section>
        </main>

        {/* 底部標籤導航欄 (TabBar) */}
        <nav class="app-tabbar">
          <button 
            className={`tab-item ${activePanel === 'panel-dashboard' ? 'active' : ''}`}
            onClick={() => switchPanel('panel-dashboard')}
          >
            <span className="tab-icon"><Activity size={18} /></span>
            <span className="tab-label">今日紀錄</span>
          </button>
          <button 
            className={`tab-item ${activePanel === 'panel-history' ? 'active' : ''}`}
            onClick={() => switchPanel('panel-history')}
          >
            <span className="tab-icon"><Calendar size={18} /></span>
            <span className="tab-label">歷史日誌</span>
          </button>
          <button 
            className={`tab-item ${activePanel === 'panel-settings' ? 'active' : ''}`}
            onClick={() => switchPanel('panel-settings')}
          >
            <span className="tab-icon"><SettingsIcon size={18} /></span>
            <span className="tab-label">設定</span>
          </button>
        </nav>
      </div>

      {/* 隱藏的拍照/選取照片 input */}
      <input 
        type="file" 
        ref={fileInputRef} 
        accept="image/*" 
        className="hidden" 
        onChange={handleFileChange}
      />

      {/* ============================================== */}
      {/* AI 拍照分析與編輯 Modal */}
      {/* ============================================== */}
      {modalOpen && (
        <div className="modal-overlay">
          <div className="modal-content glass-card animate-slide-up">
            <div className="modal-header">
              <h3>{editingLogId ? '編輯雲端飲食紀錄' : `新增 ${getMealChineseName(currentMealType)} 分析`}</h3>
              <button className="btn-close" onClick={closeAnalyzerModal}>&times;</button>
            </div>
            
            <div className="modal-scrollable-body">
              {/* 照片預覽與雷射線 */}
              <div className="scanner-container">
                {scannedImagePreview ? (
                  <img className="scanned-image" src={scannedImagePreview} alt="食物照片" />
                ) : (
                  <div className="upload-placeholder">
                    <span>📸 載入圖片中...</span>
                  </div>
                )}
                {modalState === 'loading' && <div className="laser-line"></div>}
              </div>

              {/* 階段 1: 正在分析中的狀態 */}
              {modalState === 'loading' && (
                <div className="glass-card status-card">
                  <div className="spinner"></div>
                  <div className="status-steps">
                    <div className={`status-step ${loadingSteps.compress === 'active' ? 'active' : ''} ${loadingSteps.compress === 'success' ? 'success' : ''}`}>
                      {loadingSteps.compress === 'success' ? '✅' : '⚡'} 本地高比例圖片壓縮中...
                    </div>
                    <div className={`status-step ${loadingSteps.send === 'active' ? 'active' : ''} ${loadingSteps.send === 'success' ? 'success' : ''}`}>
                      {loadingSteps.send === 'success' ? '✅' : '🌐'} 連接 OpenRouter API...
                    </div>
                    <div className={`status-step ${loadingSteps.ai === 'active' ? 'active' : ''} ${loadingSteps.ai === 'success' ? 'success' : ''}`}>
                      {loadingSteps.ai === 'success' ? '✅' : '🧠'} AI 多模態影像辨識與營養分析...
                    </div>
                  </div>
                </div>
              )}

              {/* 階段 2: 編輯與確認表單 */}
              {modalState === 'editing' && (
                <div className="result-info-card animate-fadeIn">
                  <div className="glass-card result-info-card">
                    <div className="form-row">
                      <div className="input-group">
                        <label className="input-label">🍜 食物名稱</label>
                        <input 
                          type="text" 
                          className="glass-input"
                          value={formValues.foodName}
                          onChange={(e) => setFormValues(prev => ({ ...prev, foodName: e.target.value }))}
                        />
                      </div>
                    </div>

                    <div className="form-row flex-row">
                      <div className="input-group percent-50">
                        <label className="input-label">🔥 熱量 (kcal)</label>
                        <input 
                          type="number" 
                          className="glass-input"
                          value={formValues.calories}
                          onChange={(e) => setFormValues(prev => ({ ...prev, calories: Math.round(Number(e.target.value)) }))}
                        />
                      </div>
                      <div className="input-group percent-50">
                        <label className="input-label">⚖️ 預估重量 (g)</label>
                        <input 
                          type="number" 
                          className="glass-input"
                          value={formValues.weight}
                          onChange={(e) => setFormValues(prev => ({ ...prev, weight: Math.round(Number(e.target.value)) }))}
                        />
                      </div>
                    </div>

                    <p className="input-label">🍗 三大營養素重量 (克)</p>
                    <div className="form-row flex-row text-center">
                      <div className="input-group percent-33">
                        <label className="input-label text-protein">蛋白質 (g)</label>
                        <input 
                          type="number" 
                          className="glass-input" 
                          step="0.1"
                          value={formValues.protein}
                          onChange={(e) => setFormValues(prev => ({ ...prev, protein: parseFloat(Number(e.target.value).toFixed(1)) || 0 }))}
                        />
                      </div>
                      <div className="input-group percent-33">
                        <label className="input-label text-carbs">碳水 (g)</label>
                        <input 
                          type="number" 
                          className="glass-input" 
                          step="0.1"
                          value={formValues.carbs}
                          onChange={(e) => setFormValues(prev => ({ ...prev, carbs: parseFloat(Number(e.target.value).toFixed(1)) || 0 }))}
                        />
                      </div>
                      <div className="input-group percent-33">
                        <label className="input-label text-fat">脂肪 (g)</label>
                        <input 
                          type="number" 
                          className="glass-input" 
                          step="0.1"
                          value={formValues.fat}
                          onChange={(e) => setFormValues(prev => ({ ...prev, fat: parseFloat(Number(e.target.value).toFixed(1)) || 0 }))}
                        />
                      </div>
                    </div>

                    <div className="input-group">
                      <label className="input-label">💡 AI 營養點評與飲食建議</label>
                      <textarea 
                        className="glass-input textarea-notes" 
                        rows="3"
                        value={formValues.aiNotes}
                        onChange={(e) => setFormValues(prev => ({ ...prev, aiNotes: e.target.value }))}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="modal-footer">
              {editingLogId ? (
                <button className="btn btn-danger" onClick={handleDeleteLog}>
                  <Trash2 size={14} /> 刪除紀錄
                </button>
              ) : (
                <button className="btn btn-secondary" onClick={closeAnalyzerModal}>取消</button>
              )}
              {modalState === 'editing' && (
                <button className="btn btn-primary" onClick={handleSaveLog}>
                  <Check size={14} /> {editingLogId ? '儲存修改' : '確認保存'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast 提示氣泡 */}
      {toast.show && (
        <div className="toast-container">
          <span>{toast.message}</span>
        </div>
      )}
    </>
  );
}
