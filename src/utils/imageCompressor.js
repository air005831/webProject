/**
 * GlowCal AI - 本地圖片等比壓縮處理工具
 * 
 * 原理：將手機拍攝的大圖 (5MB~10MB) 使用 HTML5 Canvas 在瀏覽器本地等比縮放，
 * 壓縮成最大寬/高 800px、質量 82% 的 JPEG，以加速 API 上傳並節省 Supabase 儲存空間。
 */
export function compressImage(file, maxWidth = 800, maxHeight = 800) {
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

                // 轉為 Blob (用於資料庫上傳) 與 Data URL (用於 API 視覺模型)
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
