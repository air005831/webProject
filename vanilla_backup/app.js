/**
 * GlowCal AI - 智慧拍照熱量紀錄 Core JavaScript
 * 
 * 核心功能：
 * 1. 響應式 UI 面板與 Tab 切換管理
 * 2. 瀏覽器 IndexedDB 本地資料庫儲存日誌與照片 (免伺服器，100% 隱私)
 * 3. 圖片壓縮 (HTML5 Canvas) 避免超載，提升 API 回傳速度
 * 4. 串接 OpenRouter API (預設使用 google/gemini-2.5-flash:free) 進行食物多模態分析
 * 5. 環狀進度條 (SVG) 與三大營養素動態渲染
 * 6. 歷史日誌管理、資料備份匯出與匯入
 */

// ==========================================================================
// 1. 全局配置與狀態管理
// ==========================================================================
const APP_STATE = {
    activePanel: 'panel-dashboard',
    activeDate: getLocalDateString(new Date()), // 格式 YYYY-MM-DD
    currentMealType: null, // 用於記錄當前點擊的餐點類型
    activeImageBlob: null, // 暫存目前正在分析的圖片
    activeImageDataUrl: null, // 暫存圖片 base64
    dailyLogs: [], // 當前日期之所有餐點資料
    settings: {
        apiKey: '',
        model: 'google/gemini-2.5-flash:free',
        customModel: '',
        targetCal: 2000,
        pPercent: 20,
        cPercent: 50,
        fPercent: 30
    }
};

// ==========================================================================
// 2. 本地 LocalStorage 設定管理
// ==========================================================================
function loadSettings() {
    const saved = localStorage.getItem('glowcal_settings');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            APP_STATE.settings = { ...APP_STATE.settings, ...parsed };
        } catch (e) {
            console.error('載入設定失敗，還原預設值', e);
        }
    }
    // 同步到 UI 介面
    document.getElementById('settings-api-key').value = APP_STATE.settings.apiKey || '';
    document.getElementById('settings-model').value = APP_STATE.settings.model || 'google/gemini-2.5-flash:free';
    document.getElementById('settings-custom-model').value = APP_STATE.settings.customModel || '';
    document.getElementById('settings-target-cal').value = APP_STATE.settings.targetCal || 2000;
    
    document.getElementById('settings-p-percent').value = APP_STATE.settings.pPercent || 20;
    document.getElementById('settings-c-percent').value = APP_STATE.settings.cPercent || 50;
    document.getElementById('settings-f-percent').value = APP_STATE.settings.fPercent || 30;

    // 自訂模型欄位顯示邏輯
    if (APP_STATE.settings.model === 'custom') {
        document.getElementById('custom-model-group').classList.remove('hidden');
    }

    updateSettingsSliders();
}

function saveSettings() {
    localStorage.setItem('glowcal_settings', JSON.stringify(APP_STATE.settings));
    updateDashboard();
}

function updateSettingsSliders() {
    const pVal = parseInt(document.getElementById('settings-p-percent').value);
    const cVal = parseInt(document.getElementById('settings-c-percent').value);
    const fVal = parseInt(document.getElementById('settings-f-percent').value);
    
    document.getElementById('val-protein-percent').innerText = `${pVal}%`;
    document.getElementById('val-carbs-percent').innerText = `${cVal}%`;
    document.getElementById('val-fat-percent').innerText = `${fVal}%`;

    const total = pVal + cVal + fVal;
    const errorMsg = document.getElementById('macro-error-msg');
    
    if (total !== 100) {
        errorMsg.classList.remove('hidden');
        document.getElementById('macro-current-total').innerText = total;
    } else {
        errorMsg.classList.add('hidden');
    }

    APP_STATE.settings.pPercent = pVal;
    APP_STATE.settings.cPercent = cVal;
    APP_STATE.settings.fPercent = fVal;
}

// ==========================================================================
// 3. IndexedDB 資料庫工具模組
// ==========================================================================
const DB_NAME = 'GlowCalDB';
const DB_VERSION = 1;

function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = function(e) {
            const db = e.target.result;
            // 儲存文字日誌資料
            if (!db.objectStoreNames.contains('logs')) {
                db.createObjectStore('logs', { keyPath: 'id' });
            }
            // 儲存照片 Blob
            if (!db.objectStoreNames.contains('images')) {
                db.createObjectStore('images', { keyPath: 'id' });
            }
        };

        request.onsuccess = function(e) {
            resolve(e.target.result);
        };

        request.onerror = function(e) {
            reject(e.target.error);
        };
    });
}

// 通用交易處理
async function dbTransaction(storeName, mode, callback) {
    const db = await initDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const store = transaction.objectStore(storeName);
        const request = callback(store);

        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = (e) => reject(e.target.error);
    });
}

// 儲存飲食日誌與照片
async function saveMealLog(logEntry, imageBlob) {
    const logId = logEntry.id || `log_${Date.now()}`;
    logEntry.id = logId;
    logEntry.timestamp = logEntry.timestamp || Date.now();

    // 1. 儲存圖片 Blob
    if (imageBlob) {
        logEntry.imageId = `img_${logId}`;
        await dbTransaction('images', 'readwrite', (store) => {
            return store.put({ id: logEntry.imageId, blob: imageBlob });
        });
    }

    // 2. 儲存日誌
    await dbTransaction('logs', 'readwrite', (store) => {
        return store.put(logEntry);
    });

    return logEntry;
}

// 獲取特定日期的所有日誌
async function getLogsByDate(dateStr) {
    const db = await initDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction('logs', 'readonly');
        const store = transaction.objectStore('logs');
        const request = store.getAll();

        transaction.oncomplete = () => {
            const allLogs = request.result || [];
            // 過濾出符合日期的日誌
            const filtered = allLogs.filter(log => log.date === dateStr);
            resolve(filtered);
        };
        transaction.onerror = (e) => reject(e.target.error);
    });
}

// 獲取照片 Blob
async function getMealImage(imageId) {
    if (!imageId) return null;
    try {
        const result = await dbTransaction('images', 'readonly', (store) => {
            return store.get(imageId);
        });
        return result ? result.blob : null;
    } catch (e) {
        console.error('讀取照片失敗', e);
        return null;
    }
}

// 刪除日誌與照片
async function deleteMealLog(logId, imageId) {
    if (imageId) {
        await dbTransaction('images', 'readwrite', (store) => {
            return store.delete(imageId);
        });
    }
    await dbTransaction('logs', 'readwrite', (store) => {
        return store.delete(logId);
    });
}

// ==========================================================================
// 4. 影像處理模組 (Canvas 壓縮)
// ==========================================================================
/**
 * 壓縮上傳的圖片檔案，減少 OpenRouter 上傳流量與延遲
 */
function compressImage(file, maxWidth = 800, maxHeight = 800) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                // 進行等比例縮放
                if (width > height) {
                    if (width > maxWidth) {
                        height = Math.round((height * maxWidth) / width);
                        width = maxWidth;
                    }
                } else {
                    if (height > maxHeight) {
                        width = Math.round((width * maxHeight) / height);
                        height = maxHeight;
                    }
                }

                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);

                // 轉為 Blob (用於本地資料庫) 與 Data URL (用於 API 傳輸)
                canvas.toBlob((blob) => {
                    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
                    resolve({ blob, dataUrl });
                }, 'image/jpeg', 0.82);
            };
            img.onerror = reject;
            img.src = e.target.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// ==========================================================================
// 5. OpenRouter API 多模態識別串接
// ==========================================================================
/**
 * 發送請求給 OpenRouter API，識別食物照片
 */
async function analyzeFoodPhoto(base64DataUrl) {
    const apiKey = APP_STATE.settings.apiKey;
    if (!apiKey) {
        throw new Error('請先在設定面板輸入您的 OpenRouter API 金鑰！');
    }

    // 取得乾淨的 base64 文字與 mime 類型
    const matches = base64DataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
    if (!matches || matches.length < 3) {
        throw new Error('解析照片失敗，格式無效');
    }
    const mimeType = matches[1];
    const base64Data = matches[2];

    const modelName = APP_STATE.settings.model === 'custom' 
        ? APP_STATE.settings.customModel 
        : APP_STATE.settings.model;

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
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': window.location.origin || 'http://localhost:3000', // OpenRouter 需求
        'X-Title': 'GlowCal AI Calorie Tracker'
    };

    const requestBody = {
        model: modelName,
        messages: [
            {
                role: 'system',
                content: systemPrompt
            },
            {
                role: 'user',
                content: [
                    {
                        type: 'text',
                        text: 'Analyze the food in this picture and output the requested JSON object.'
                    },
                    {
                        type: 'image_url',
                        image_url: {
                            url: `data:${mimeType};base64,${base64Data}`
                        }
                    }
                ]
            }
        ],
        temperature: 0.1 // 降低隨機度以提高 JSON 結構穩定性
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
    
    // 防呆處理：提取 JSON。有些模型即使規定了依然會包 ```json ... ```
    if (aiResultText.includes('```')) {
        const jsonMatch = aiResultText.match(/```(?:json)?\s*([\s\S]+?)\s*```/);
        if (jsonMatch && jsonMatch[1]) {
            aiResultText = jsonMatch[1].trim();
        }
    }

    try {
        const nutritionData = JSON.parse(aiResultText);
        // 防呆校正屬性值，確保都是合理數值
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
        console.error('AI 回傳 JSON 解析失敗。原始文字為:', aiResultText, e);
        throw new Error('AI 返回的格式不正確，請再試一次或手動輸入！');
    }
}

// ==========================================================================
// 6. UI 渲染與互動邏輯 (Dashboard & History & Settings)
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
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[0]} 年 ${parseInt(parts[1])} 月 ${parseInt(parts[2])} 日`;
}

// 顯示提示訊息 (Toast)
function showToast(message, duration = 3000) {
    const toast = document.getElementById('toast-notification');
    const toastMsg = document.getElementById('toast-message');
    toastMsg.innerText = message;
    toast.classList.remove('hidden');
    
    // 清除舊定時器
    if (window.toastTimeout) clearTimeout(window.toastTimeout);
    
    window.toastTimeout = setTimeout(() => {
        toast.classList.add('hidden');
    }, duration);
}

// 切換面板
function switchPanel(panelId) {
    document.querySelectorAll('.app-panel').forEach(panel => {
        panel.classList.remove('active');
    });
    document.querySelectorAll('.tab-item').forEach(btn => {
        btn.classList.remove('active');
    });

    const targetPanel = document.getElementById(panelId);
    if (targetPanel) targetPanel.classList.add('active');

    const targetTab = document.querySelector(`.tab-item[data-target="${panelId}"]`);
    if (targetTab) targetTab.classList.add('active');

    APP_STATE.activePanel = panelId;

    // 面板特定初始化
    if (panelId === 'panel-dashboard') {
        // 首頁重載當天資料
        loadDailyLogs();
    } else if (panelId === 'panel-history') {
        // 歷史面板初始化為當天日期
        const picker = document.getElementById('history-date-picker');
        if (!picker.value) {
            picker.value = APP_STATE.activeDate;
            loadHistoryForDate(APP_STATE.activeDate);
        }
    }
}

// 更新首頁儀表板數據
async function updateDashboard() {
    const logs = APP_STATE.dailyLogs;
    const target = APP_STATE.settings.targetCal;

    // 1. 加總營養素
    let consumed = 0;
    let protein = 0;
    let carbs = 0;
    let fat = 0;

    // 初始化四大餐點區塊顯示
    const mealsData = {
        breakfast: { calories: 0, logs: [] },
        lunch: { calories: 0, logs: [] },
        dinner: { calories: 0, logs: [] },
        snack: { calories: 0, logs: [] }
    };

    logs.forEach(log => {
        consumed += log.calories;
        protein += log.protein;
        carbs += log.carbs;
        fat += log.fat;

        if (mealsData[log.mealType]) {
            mealsData[log.mealType].calories += log.calories;
            mealsData[log.mealType].logs.push(log);
        }
    });

    // 2. 剩餘熱量計算
    const remaining = Math.max(0, target - consumed);
    document.getElementById('calorie-remaining').innerText = remaining.toLocaleString();
    document.getElementById('calorie-consumed').innerText = consumed.toLocaleString();
    document.getElementById('calorie-target-display').innerText = target.toLocaleString();

    // 3. 更新環狀進度條
    const progressCircle = document.getElementById('calorie-progress-bar');
    const radius = 52;
    const circumference = 2 * Math.PI * radius; // 約 326.72
    const percent = Math.min(1, consumed / target);
    const strokeOffset = circumference - (percent * circumference);
    progressCircle.style.strokeDashoffset = strokeOffset;

    // 4. 計算並更新三大營養素目標量（克）
    // 蛋白質 1g = 4kcal, 碳水 1g = 4kcal, 脂肪 1g = 9kcal
    const targetP = Math.round((target * (APP_STATE.settings.pPercent / 100)) / 4);
    const targetC = Math.round((target * (APP_STATE.settings.cPercent / 100)) / 4);
    const targetF = Math.round((target * (APP_STATE.settings.fPercent / 100)) / 9);

    document.getElementById('macro-p-target').innerText = targetP;
    document.getElementById('macro-c-target').innerText = targetC;
    document.getElementById('macro-f-target').innerText = targetF;

    document.getElementById('macro-p-current').innerText = Math.round(protein);
    document.getElementById('macro-c-current').innerText = Math.round(carbs);
    document.getElementById('macro-f-current').innerText = Math.round(fat);

    // 進度條比例
    const pPercent = Math.min(100, Math.round((protein / targetP) * 100)) || 0;
    const cPercent = Math.min(100, Math.round((carbs / targetC) * 100)) || 0;
    const fPercent = Math.min(100, Math.round((fat / targetF) * 100)) || 0;

    document.getElementById('macro-p-bar').style.width = `${pPercent}%`;
    document.getElementById('macro-c-bar').style.width = `${cPercent}%`;
    document.getElementById('macro-f-bar').style.width = `${fPercent}%`;

    // 5. 渲染四大餐點卡片
    for (const [mealType, data] of Object.entries(mealsData)) {
        const calBadge = document.getElementById(`meal-cal-${mealType}`);
        const contentArea = document.getElementById(`meal-content-${mealType}`);
        
        calBadge.innerText = `${data.calories} kcal`;

        if (data.logs.length === 0) {
            // 空狀態
            contentArea.classList.add('empty');
            contentArea.innerHTML = `
                <div class="empty-state">
                    <div class="add-icon">+</div>
                    <p>拍照分析${getMealChineseName(mealType)}</p>
                </div>
            `;
        } else {
            // 有資料狀態：取第一筆有照片的做為封面，若多筆可合併顯示
            contentArea.classList.remove('empty');
            const mainLog = data.logs[0];
            const imgBlob = await getMealImage(mainLog.imageId);
            const imgSrc = imgBlob ? URL.createObjectURL(imgBlob) : '';

            // 加總該類別所有的餐點名稱
            const combinedName = data.logs.map(l => l.foodName).join(' + ');

            contentArea.innerHTML = `
                <img class="food-preview-img" src="${imgSrc || 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%25%22 height=%22100%25%22 fill=%22%231A2135%22/><text x=%2250%25%22 y=%2250%25%22 dominant-baseline=%22middle%22 text-anchor=%22middle%22 fill=%22%236B7280%22 font-size=%2212%22>無照片</text></svg>'}" alt="食物照片">
                <div class="food-preview-overlay">
                    <span class="food-title">${combinedName}</span>
                    <div class="food-info-pills">
                        <span class="food-pill">P:${Math.round(protein)}g</span>
                        <span class="food-pill">C:${Math.round(carbs)}g</span>
                        <span class="food-pill">F:${Math.round(fat)}g</span>
                    </div>
                </div>
            `;
        }
    }
}

// 取得餐點中文名稱
function getMealChineseName(type) {
    const dict = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '點心' };
    return dict[type] || type;
}

// 載入今日的日誌
async function loadDailyLogs() {
    try {
        APP_STATE.dailyLogs = await getLogsByDate(APP_STATE.activeDate);
        updateDashboard();
    } catch (e) {
        console.error('讀取日誌失敗', e);
        showToast('資料庫讀取失敗');
    }
}

// ==========================================================================
// 7. 歷史日誌搜尋模組
// ==========================================================================
async function loadHistoryForDate(dateStr) {
    const summaryBox = document.getElementById('history-summary-box');
    const historyList = document.getElementById('history-list');

    try {
        const logs = await getLogsByDate(dateStr);
        
        if (logs.length === 0) {
            summaryBox.classList.add('hidden');
            historyList.innerHTML = `
                <div class="history-empty-state">
                    <div class="empty-icon">🍽️</div>
                    <p>此日期尚無任何熱量紀錄</p>
                </div>
            `;
            return;
        }

        // 1. 計算該日總和
        let totalCal = 0;
        let protein = 0;
        let carbs = 0;
        let fat = 0;

        logs.forEach(log => {
            totalCal += log.calories;
            protein += log.protein;
            carbs += log.carbs;
            fat += log.fat;
        });

        document.getElementById('history-cal-total').innerText = totalCal.toLocaleString();
        document.getElementById('history-macro-p').innerText = Math.round(protein);
        document.getElementById('history-macro-c').innerText = Math.round(carbs);
        document.getElementById('history-macro-f').innerText = Math.round(fat);
        summaryBox.classList.remove('hidden');

        // 2. 渲染時間軸清單
        historyList.innerHTML = '';
        
        // 排序：早餐 -> 午餐 -> 晚餐 -> 點心
        const mealOrder = { breakfast: 1, lunch: 2, dinner: 3, snack: 4 };
        logs.sort((a, b) => mealOrder[a.mealType] - mealOrder[b.mealType]);

        for (const log of logs) {
            const imgBlob = await getMealImage(log.imageId);
            const imgSrc = imgBlob ? URL.createObjectURL(imgBlob) : '';

            const itemCard = document.createElement('div');
            itemCard.className = 'glass-card history-item-card';
            itemCard.innerHTML = `
                <div class="history-item-img-box">
                    <img class="history-item-img" src="${imgSrc || 'data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%25%22 height=%22100%25%22 fill=%22%231B2135%22/></svg>'}" alt="食物照片">
                </div>
                <div class="history-item-detail">
                    <div class="history-item-row-1">
                        <span class="history-item-title">${getMealChineseName(log.mealType)}: ${log.foodName}</span>
                        <span class="history-item-cal">${log.calories} kcal</span>
                    </div>
                    <p class="history-item-desc">${log.aiNotes || ''}</p>
                    <div class="history-item-macros">
                        <span class="text-protein">P: ${log.protein}g</span>
                        <span class="text-carbs">C: ${log.carbs}g</span>
                        <span class="text-fat">F: ${log.fat}g</span>
                    </div>
                </div>
            `;
            
            // 點擊卡片可開啟編輯/刪除
            itemCard.addEventListener('click', () => {
                openEditModal(log, imgBlob);
            });

            historyList.appendChild(itemCard);
        }

    } catch (e) {
        console.error('載入歷史日誌失敗', e);
        showToast('讀取歷史紀錄失敗');
    }
}

// ==========================================================================
// 8. 拍照與 AI 分析流程管理 (Modal UI Controls)
// ==========================================================================

// 開啟新增視窗 (點擊首頁餐點卡片)
function openAnalyzerForMeal(mealType) {
    if (!APP_STATE.settings.apiKey) {
        showToast('請先前往「設定」面板輸入您的 OpenRouter API 金鑰！', 4000);
        switchPanel('panel-settings');
        return;
    }

    APP_STATE.currentMealType = mealType;
    APP_STATE.activeImageBlob = null;
    APP_STATE.activeImageDataUrl = null;
    APP_STATE.editingLogId = null; // 清除編輯狀態

    // 重設 Modal UI
    document.getElementById('analyzer-modal-title').innerText = `新增 ${getMealChineseName(mealType)} 分析`;
    document.getElementById('scanned-image-preview').src = '';
    document.getElementById('upload-placeholder').classList.remove('hidden');
    document.getElementById('scanner-laser').classList.add('hidden');
    document.getElementById('analysis-loading-box').classList.add('hidden');
    document.getElementById('analysis-result-box').classList.add('hidden');
    
    document.getElementById('btn-confirm-save').classList.add('hidden');
    document.getElementById('modal-analyzer').classList.remove('hidden');

    // 觸發相機/圖片檔案選擇
    document.getElementById('camera-file-input').click();
}

// 開啟編輯/檢視視窗 (點擊歷史列表項目)
function openEditModal(logEntry, imageBlob) {
    APP_STATE.editingLogId = logEntry.id;
    APP_STATE.currentMealType = logEntry.mealType;
    APP_STATE.activeImageBlob = imageBlob;
    
    document.getElementById('analyzer-modal-title').innerText = `編輯 ${getMealChineseName(logEntry.mealType)} 紀錄`;
    
    // 預覽圖片
    const preview = document.getElementById('scanned-image-preview');
    if (imageBlob) {
        preview.src = URL.createObjectURL(imageBlob);
        document.getElementById('upload-placeholder').classList.add('hidden');
    } else {
        preview.src = '';
        document.getElementById('upload-placeholder').classList.remove('hidden');
    }

    document.getElementById('scanner-laser').classList.add('hidden');
    document.getElementById('analysis-loading-box').classList.add('hidden');
    
    // 載入舊數據到表單
    document.getElementById('result-food-name').value = logEntry.foodName;
    document.getElementById('result-weight').value = logEntry.weight;
    document.getElementById('result-calories').value = logEntry.calories;
    document.getElementById('result-protein').value = logEntry.protein;
    document.getElementById('result-carbs').value = logEntry.carbs;
    document.getElementById('result-fat').value = logEntry.fat;
    document.getElementById('result-ai-notes').value = logEntry.aiNotes || '';

    document.getElementById('analysis-result-box').classList.remove('hidden');
    
    // 支援刪除按鈕 (我們直接把取消按鈕改成「刪除紀錄」)
    const cancelBtn = document.getElementById('btn-cancel-save');
    cancelBtn.innerText = '🗑️ 刪除紀錄';
    cancelBtn.className = 'btn btn-danger';
    
    const confirmBtn = document.getElementById('btn-confirm-save');
    confirmBtn.classList.remove('hidden');
    confirmBtn.innerText = '💾 儲存修改';

    document.getElementById('modal-analyzer').classList.remove('hidden');
}

// 處理相機/檔案選取後的流程
async function handleFileSelect(file) {
    if (!file) return;

    const preview = document.getElementById('scanned-image-preview');
    const laser = document.getElementById('scanner-laser');
    const placeholder = document.getElementById('upload-placeholder');
    const loadingBox = document.getElementById('analysis-loading-box');
    const resultBox = document.getElementById('analysis-result-box');

    // 1. 初始化掃描視窗
    placeholder.classList.add('hidden');
    loadingBox.classList.remove('hidden');
    resultBox.classList.add('hidden');
    
    // 顯示即時預覽 (未壓縮)
    preview.src = URL.createObjectURL(file);
    laser.classList.remove('hidden');

    // 重設載入步驟狀態
    updateLoadingStep('step-compress', 'active');
    updateLoadingStep('step-send', 'pending');
    updateLoadingStep('step-ai', 'pending');

    try {
        // 2. 本地圖片壓縮處理
        const compressed = await compressImage(file);
        APP_STATE.activeImageBlob = compressed.blob;
        APP_STATE.activeImageDataUrl = compressed.dataUrl;

        // 更新預覽為壓縮後的圖片 (更省記憶體)
        preview.src = compressed.dataUrl;
        updateLoadingStep('step-compress', 'success');

        // 3. 連接 OpenRouter API 並呼叫 AI
        updateLoadingStep('step-send', 'active');
        updateLoadingStep('step-ai', 'pending');
        
        // 模擬延遲讓動畫流暢
        await new Promise(r => setTimeout(r, 400));
        updateLoadingStep('step-send', 'success');
        updateLoadingStep('step-ai', 'active');

        const aiResult = await analyzeFoodPhoto(compressed.dataUrl);
        updateLoadingStep('step-ai', 'success');

        // 4. 將 AI 識別結果帶入 UI 表單
        document.getElementById('result-food-name').value = aiResult.foodName;
        document.getElementById('result-weight').value = aiResult.weight;
        document.getElementById('result-calories').value = aiResult.calories;
        document.getElementById('result-protein').value = aiResult.protein;
        document.getElementById('result-carbs').value = aiResult.carbs;
        document.getElementById('result-fat').value = aiResult.fat;
        document.getElementById('result-ai-notes').value = aiResult.aiNotes;

        // 5. 關閉雷射動畫，切換到結果表單
        laser.classList.add('hidden');
        loadingBox.classList.add('hidden');
        resultBox.classList.remove('hidden');
        
        // 重設取消按鈕外觀為「取消」
        const cancelBtn = document.getElementById('btn-cancel-save');
        cancelBtn.innerText = '取消';
        cancelBtn.className = 'btn btn-secondary';

        const confirmBtn = document.getElementById('btn-confirm-save');
        confirmBtn.classList.remove('hidden');
        confirmBtn.innerText = '💾 確認保存';

    } catch (e) {
        console.error('AI 辨識過程發生異常', e);
        laser.classList.add('hidden');
        loadingBox.classList.add('hidden');
        showToast(e.message || '辨識失敗，請重試！');
        closeAnalyzerModal();
    }
}

// 輔助函式：更新分析步驟 UI
function updateLoadingStep(stepId, state) {
    const element = document.getElementById(stepId);
    if (!element) return;
    
    element.className = 'status-step';
    if (state === 'active') {
        element.classList.add('active');
    } else if (state === 'success') {
        element.classList.add('success');
        // 取代前面 icon 為勾勾
        const text = element.innerText.substring(2);
        element.innerText = `✅ ${text}`;
    } else {
        // pending
        const text = element.innerText.substring(2);
        element.innerText = `⏳ ${text}`;
    }
}

// 關閉 Modal
function closeAnalyzerModal() {
    document.getElementById('modal-analyzer').classList.add('hidden');
    // 清除可能產生的 Object URL 釋放記憶體
    const preview = document.getElementById('scanned-image-preview');
    if (preview.src.startsWith('blob:')) {
        URL.revokeObjectURL(preview.src);
    }
    APP_STATE.activeImageBlob = null;
    APP_STATE.activeImageDataUrl = null;
    APP_STATE.editingLogId = null;
}

// 儲存表單資料
async function handleSaveLog() {
    const foodName = document.getElementById('result-food-name').value.trim();
    const calories = Math.round(Number(document.getElementById('result-calories').value)) || 0;
    const weight = Math.round(Number(document.getElementById('result-weight').value)) || 0;
    const protein = parseFloat(Number(document.getElementById('result-protein').value).toFixed(1)) || 0;
    const carbs = parseFloat(Number(document.getElementById('result-carbs').value).toFixed(1)) || 0;
    const fat = parseFloat(Number(document.getElementById('result-fat').value).toFixed(1)) || 0;
    const aiNotes = document.getElementById('result-ai-notes').value.trim();

    if (!foodName) {
        showToast('請輸入食物名稱');
        return;
    }

    const isEdit = !!APP_STATE.editingLogId;
    
    const logEntry = {
        id: isEdit ? APP_STATE.editingLogId : `log_${Date.now()}`,
        date: APP_STATE.activeDate, // 使用當前選擇的日期
        mealType: APP_STATE.currentMealType,
        foodName,
        calories,
        weight,
        protein,
        carbs,
        fat,
        aiNotes
    };

    try {
        // 對於編輯狀態，如果沒有上傳新照片，APP_STATE.activeImageBlob 將會是原圖 Blob，依然正常寫入
        await saveMealLog(logEntry, APP_STATE.activeImageBlob);
        showToast(isEdit ? '紀錄已成功修改！' : '熱量紀錄已新增！');
        closeAnalyzerModal();
        
        // 重新整理 UI
        if (APP_STATE.activePanel === 'panel-dashboard') {
            loadDailyLogs();
        } else if (APP_STATE.activePanel === 'panel-history') {
            loadHistoryForDate(APP_STATE.activeDate);
        }
    } catch (e) {
        console.error('儲存失敗', e);
        showToast('儲存失敗，請重試');
    }
}

// 刪除目前正在編輯的日誌
async function handleDeleteCurrentLog() {
    if (!APP_STATE.editingLogId) return;

    if (!confirm('您確定要刪除這筆飲食紀錄嗎？此操作無法還原。')) {
        return;
    }

    try {
        await deleteMealLog(APP_STATE.editingLogId, `img_${APP_STATE.editingLogId}`);
        showToast('紀錄已成功刪除！');
        closeAnalyzerModal();

        // 重新整理 UI
        if (APP_STATE.activePanel === 'panel-dashboard') {
            loadDailyLogs();
        } else if (APP_STATE.activePanel === 'panel-history') {
            loadHistoryForDate(APP_STATE.activeDate);
        }
    } catch (e) {
        console.error('刪除失敗', e);
        showToast('刪除失敗，請重試');
    }
}

// ==========================================================================
// 9. 資料匯出與匯入備份功能
// ==========================================================================
/**
 * 匯出所有 IndexedDB 資料與照片為一個 JSON 備份檔案
 */
async function exportDatabase() {
    showToast('正在導出備份，請稍候...');
    try {
        // 讀取所有日誌
        const logs = await dbTransaction('logs', 'readonly', (store) => store.getAll()) || [];
        
        // 讀取所有照片並轉換為 base64
        const imagesList = await dbTransaction('images', 'readonly', (store) => store.getAll()) || [];
        
        const imagesBase64 = {};
        for (const img of imagesList) {
            if (img.blob) {
                imagesBase64[img.id] = await new Promise((resolve) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(reader.result);
                    reader.readAsDataURL(img.blob);
                });
            }
        }

        const backupData = {
            version: 1,
            exportTime: Date.now(),
            settings: APP_STATE.settings,
            logs: logs,
            images: imagesBase64
        };

        // 下載 JSON 檔案
        const jsonStr = JSON.stringify(backupData, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        
        const a = document.createElement('a');
        a.href = url;
        a.download = `glowcal_backup_${getLocalDateString(new Date())}.json`;
        document.body.appendChild(a);
        a.click();
        
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        showToast('備份匯出成功！');
    } catch (e) {
        console.error('備份匯出失敗', e);
        showToast('備份失敗：' + e.message);
    }
}

/**
 * 從 JSON 檔案還原所有的日誌與照片
 */
async function importDatabase(file) {
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const backupData = JSON.parse(e.target.result);
            if (!backupData.logs || !backupData.images) {
                throw new Error('無效的備份檔案格式');
            }

            if (!confirm('匯入備份會覆蓋目前瀏覽器的所有紀錄，是否繼續？')) {
                return;
            }

            showToast('正在還原資料，請稍候...');

            // 1. 還原設定
            if (backupData.settings) {
                APP_STATE.settings = { ...APP_STATE.settings, ...backupData.settings };
                localStorage.setItem('glowcal_settings', JSON.stringify(APP_STATE.settings));
                loadSettings();
            }

            // 2. 清空現有 IndexedDB
            await dbTransaction('logs', 'readwrite', (store) => store.clear());
            await dbTransaction('images', 'readwrite', (store) => store.clear());

            // 3. 寫入日誌
            for (const log of backupData.logs) {
                await dbTransaction('logs', 'readwrite', (store) => store.put(log));
            }

            // 4. 還原 base64 圖片為 Blob 並存入資料庫
            for (const [imgId, base64Url] of Object.entries(backupData.images)) {
                // 將 Base64 轉換為 Blob
                const response = await fetch(base64Url);
                const blob = await response.blob();
                await dbTransaction('images', 'readwrite', (store) => {
                    return store.put({ id: imgId, blob: blob });
                });
            }

            showToast('資料還原成功！');
            loadDailyLogs();
            
            if (APP_STATE.activePanel === 'panel-history') {
                loadHistoryForDate(APP_STATE.activeDate);
            }
        } catch (err) {
            console.error('匯入資料失敗', err);
            showToast('資料還原失敗，請確保檔案格式正確！');
        }
    };
    reader.readAsText(file);
}

// 刪除所有本地資料
async function clearAllDatabase() {
    if (!confirm('⚠️ 警告：這將會刪除您本機的所有飲食日誌與照片，且不可還原！\n您確定要清除所有資料嗎？')) {
        return;
    }

    try {
        await dbTransaction('logs', 'readwrite', (store) => store.clear());
        await dbTransaction('images', 'readwrite', (store) => store.clear());
        
        // 刪除 LocalStorage 設定
        localStorage.removeItem('glowcal_settings');
        
        showToast('所有本地資料已完全清除！');
        
        // 重設預設設定並重載
        APP_STATE.settings = {
            apiKey: '',
            model: 'google/gemini-2.5-flash:free',
            customModel: '',
            targetCal: 2000,
            pPercent: 20,
            cPercent: 50,
            fPercent: 30
        };
        loadSettings();
        loadDailyLogs();

        if (APP_STATE.activePanel === 'panel-history') {
            loadHistoryForDate(APP_STATE.activeDate);
        }
    } catch (e) {
        console.error('清除資料庫失敗', e);
        showToast('清除資料失敗');
    }
}

// ==========================================================================
// 10. 初始化事件監聽器與 App 啟動
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
    // 1. 初始化設定與當天日期
    loadSettings();
    
    // 初始化首頁日期標籤
    const today = new Date();
    document.getElementById('current-date-badge').innerText = formatChineseDate(APP_STATE.activeDate);

    // 2. 載入當日資料
    loadDailyLogs();

    // 3. 底部選單 Tab 切換
    document.querySelectorAll('.tab-item').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.getAttribute('data-target');
            switchPanel(target);
        });
    });

    // 4. 首頁四大餐點點擊拍照
    document.querySelectorAll('.meal-card').forEach(card => {
        card.addEventListener('click', () => {
            const type = card.getAttribute('data-meal-type');
            openAnalyzerForMeal(type);
        });
    });

    // 5. 檔案選擇監聽
    document.getElementById('camera-file-input').addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
            handleFileSelect(e.target.files[0]);
            // 清空 value 確保下次選取同張照片依然會觸發 change 事件
            e.target.value = '';
        }
    });

    // 6. Modal 控制按鈕
    document.getElementById('btn-close-analyzer').addEventListener('click', closeAnalyzerModal);
    
    document.getElementById('btn-cancel-save').addEventListener('click', () => {
        if (APP_STATE.editingLogId) {
            // 在編輯模式下，取消按鈕作用是「刪除紀錄」
            handleDeleteCurrentLog();
        } else {
            closeAnalyzerModal();
        }
    });
    
    document.getElementById('btn-confirm-save').addEventListener('click', handleSaveLog);

    // 7. 設定頁面監聽
    
    // 密碼金鑰明碼切換
    document.getElementById('toggle-api-key').addEventListener('click', () => {
        const input = document.getElementById('settings-api-key');
        const btn = document.getElementById('toggle-api-key');
        if (input.type === 'password') {
            input.type = 'text';
            btn.innerText = '🔒';
        } else {
            input.type = 'password';
            btn.innerText = '👁️';
        }
    });

    // API Key 變更
    document.getElementById('settings-api-key').addEventListener('input', (e) => {
        APP_STATE.settings.apiKey = e.target.value.trim();
        saveSettings();
    });

    // 模型變更
    document.getElementById('settings-model').addEventListener('change', (e) => {
        APP_STATE.settings.model = e.target.value;
        const customGroup = document.getElementById('custom-model-group');
        if (e.target.value === 'custom') {
            customGroup.classList.remove('hidden');
        } else {
            customGroup.classList.add('hidden');
        }
        saveSettings();
    });

    // 自訂模型變更
    document.getElementById('settings-custom-model').addEventListener('input', (e) => {
        APP_STATE.settings.customModel = e.target.value.trim();
        saveSettings();
    });

    // 每日目標卡路里變更
    document.getElementById('settings-target-cal').addEventListener('input', (e) => {
        APP_STATE.settings.targetCal = Math.max(500, Math.round(Number(e.target.value)) || 2000);
        saveSettings();
    });

    // 三大營養素 slider 監聽
    ['settings-p-percent', 'settings-c-percent', 'settings-f-percent'].forEach(sliderId => {
        document.getElementById(sliderId).addEventListener('input', () => {
            updateSettingsSliders();
            saveSettings();
        });
    });

    // 8. 歷史紀錄面板日期切換
    document.getElementById('history-date-picker').addEventListener('change', (e) => {
        if (e.target.value) {
            APP_STATE.activeDate = e.target.value;
            // 同步首頁上方顯示日期
            document.getElementById('current-date-badge').innerText = formatChineseDate(e.target.value);
            loadHistoryForDate(e.target.value);
        }
    });

    // 9. 備份與匯出匯入按鈕
    document.getElementById('btn-export-data').addEventListener('click', exportDatabase);
    
    document.getElementById('btn-import-trigger').addEventListener('click', () => {
        document.getElementById('import-file-input').click();
    });

    document.getElementById('import-file-input').addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
            importDatabase(e.target.files[0]);
            e.target.value = ''; // 清空
        }
    });

    document.getElementById('btn-clear-data').addEventListener('click', clearAllDatabase);
});
