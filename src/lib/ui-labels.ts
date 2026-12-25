// Small labels for the reader shell. Settings pages use pi-web's own i18n keys;
// only the handful of strings unique to this tool live here.

const LABELS: Record<string, Record<string, string>> = {
  "md.searchPlaceholder": { "zh-CN": "筛选文件…", "zh-TW": "篩選檔案…", en: "Filter files…", ko: "파일 필터…", ru: "Фильтр файлов…" },
  "md.noMatches": { "zh-CN": "没有匹配的文件", "zh-TW": "沒有符合的檔案", en: "No matching files", ko: "일치하는 파일 없음", ru: "Нет подходящих файлов" },
  "md.refreshFiles": { "zh-CN": "刷新文件列表", "zh-TW": "重新整理檔案清單", en: "Refresh files", ko: "파일 목록 새로 고침", ru: "Обновить список файлов" },
  "md.hidePanel": { "zh-CN": "隐藏文件面板", "zh-TW": "隱藏檔案面板", en: "Hide file panel", ko: "파일 패널 숨기기", ru: "Скрыть панель файлов" },
  "md.showPanel": { "zh-CN": "显示文件面板", "zh-TW": "顯示檔案面板", en: "Show file panel", ko: "파일 패널 표시", ru: "Показать панель файлов" },
  "md.bodyFontSize": { "zh-CN": "正文字体大小", "zh-TW": "正文字體大小", en: "Body font size", ko: "본문 글꼴 크기", ru: "Размер шрифта текста" },
  "md.resetBodyFontSize": { "zh-CN": "重置正文字体大小", "zh-TW": "重設正文字體大小", en: "Reset body font size", ko: "본문 글꼴 크기 초기화", ru: "Сбросить размер шрифта" },
  "md.contentWidth": { "zh-CN": "内容宽度", "zh-TW": "內容寬度", en: "Content width", ko: "콘텐츠 너비", ru: "Ширина содержимого" },
  "md.resetContentWidth": { "zh-CN": "重置内容宽度", "zh-TW": "重設內容寬度", en: "Reset content width", ko: "콘텐츠 너비 초기화", ru: "Сбросить ширину содержимого" },
  "md.pickFile": { "zh-CN": "从左侧选择一个文件", "zh-TW": "從左側選擇一個檔案", en: "Choose a file from the panel", ko: "왼쪽 패널에서 파일을 선택하세요", ru: "Выберите файл на панели слева" },
  "md.pickFileHint": { "zh-CN": "Markdown、代码、图片、PDF 都能直接打开", "zh-TW": "Markdown、程式碼、圖片、PDF 都能直接開啟", en: "Markdown, code, images and PDFs open right here", ko: "Markdown, 코드, 이미지, PDF를 바로 열 수 있습니다", ru: "Markdown, код, изображения и PDF открываются здесь" },
  "md.lines": { "zh-CN": "行", "zh-TW": "行", en: "lines", ko: "줄", ru: "строк" },
  "md.fileGone": { "zh-CN": "文件已被移动或删除", "zh-TW": "檔案已被移動或刪除", en: "The file was moved or deleted", ko: "파일이 이동되었거나 삭제되었습니다", ru: "Файл перемещён или удалён" },
  "md.tooLarge": { "zh-CN": "文件过大，无法在这里预览", "zh-TW": "檔案過大，無法在這裡預覽", en: "File too large to preview here", ko: "파일이 너무 커서 미리 볼 수 없습니다", ru: "Файл слишком велик для предпросмотра" },
  "md.loadFailed": { "zh-CN": "无法载入文件", "zh-TW": "無法載入檔案", en: "Could not load the file", ko: "파일을 불러올 수 없습니다", ru: "Не удалось загрузить файл" },
  "md.treeFailed": { "zh-CN": "无法载入文件列表", "zh-TW": "無法載入檔案清單", en: "Could not load the file list", ko: "파일 목록을 불러올 수 없습니다", ru: "Не удалось загрузить список файлов" },
  "md.emptyFolder": { "zh-CN": "这个文件夹是空的", "zh-TW": "這個資料夾是空的", en: "This folder is empty", ko: "폴더가 비어 있습니다", ru: "Папка пуста" },
  "md.openRaw": { "zh-CN": "在新标签页打开", "zh-TW": "在新分頁開啟", en: "Open in a new tab", ko: "새 탭에서 열기", ru: "Открыть в новой вкладке" },
  "md.backToApp": { "zh-CN": "返回预览", "zh-TW": "返回預覽", en: "Back to preview", ko: "미리보기로 돌아가기", ru: "Вернуться к просмотру" },
  "md.splitMode": { "zh-CN": "预览模式", "zh-TW": "預覽模式", en: "Preview mode", ko: "미리 보기 모드", ru: "Режим предпросмотра" },
  "md.splitModeHint": { "zh-CN": "左侧预览，右侧源代码（可编辑）", "zh-TW": "左側預覽，右側原始碼（可編輯）", en: "Preview on the left, editable source on the right", ko: "왼쪽 미리 보기, 오른쪽 편집 가능한 소스", ru: "Слева предпросмотр, справа редактор исходника" },
  "md.save": { "zh-CN": "保存", "zh-TW": "儲存", en: "Save", ko: "저장", ru: "Сохранить" },
  "md.saving": { "zh-CN": "保存中…", "zh-TW": "儲存中…", en: "Saving…", ko: "저장 중…", ru: "Сохранение…" },
  "md.saved": { "zh-CN": "已保存", "zh-TW": "已儲存", en: "Saved", ko: "저장됨", ru: "Сохранено" },
  "md.unsaved": { "zh-CN": "未保存", "zh-TW": "未儲存", en: "Unsaved", ko: "저장 안 됨", ru: "Не сохранено" },
  "md.saveFailed": { "zh-CN": "保存失败", "zh-TW": "儲存失敗", en: "Could not save", ko: "저장하지 못했습니다", ru: "Не удалось сохранить" },
  "md.editorLabel": { "zh-CN": "源代码编辑器（Ctrl+S 保存）", "zh-TW": "原始碼編輯器（Ctrl+S 儲存）", en: "Source editor (Ctrl+S to save)", ko: "소스 편집기(Ctrl+S 저장)", ru: "Редактор исходника (Ctrl+S — сохранить)" },
  "md.settings": { "zh-CN": "设置", "zh-TW": "設定", en: "Settings", ko: "설정", ru: "Настройки" },
  "md.openFile": { "zh-CN": "打开新文件", "zh-TW": "開啟新檔案", en: "Open file", ko: "새 파일 열기", ru: "Открыть файл" },
  "md.openFolder": { "zh-CN": "打开新文件夹", "zh-TW": "開啟新資料夾", en: "Open folder", ko: "새 폴더 열기", ru: "Открыть папку" },
  "md.openFiles": { "zh-CN": "打开的文件", "zh-TW": "開啟的檔案", en: "Open Files", ko: "열린 파일", ru: "Открытые файлы" },
  "md.folderSection": { "zh-CN": "文件夹", "zh-TW": "資料夾", en: "Folder", ko: "폴더", ru: "Папка" },
  "md.closeFolder": { "zh-CN": "关闭文件夹", "zh-TW": "關閉資料夾", en: "Close folder", ko: "폴더 닫기", ru: "Закрыть папку" },
  "md.menuNewFile": { "zh-CN": "新建文件", "zh-TW": "新增檔案", en: "New file", ko: "새 파일", ru: "Новый файл" },
  "md.menuNewFolder": { "zh-CN": "新建文件夹", "zh-TW": "新增資料夾", en: "New folder", ko: "새 폴더", ru: "Новая папка" },
  "md.menuRename": { "zh-CN": "重命名", "zh-TW": "重新命名", en: "Rename", ko: "이름 바꾸기", ru: "Переименовать" },
  "md.namePlaceholder": { "zh-CN": "名称", "zh-TW": "名稱", en: "Name", ko: "이름", ru: "Имя" },
  "md.createFailed": { "zh-CN": "新建失败", "zh-TW": "新增失敗", en: "Could not create", ko: "만들지 못했습니다", ru: "Не удалось создать" },
  "md.renameFailed": { "zh-CN": "重命名失败", "zh-TW": "重新命名失敗", en: "Could not rename", ko: "이름을 바꾸지 못했습니다", ru: "Не удалось переименовать" },
  "md.nameExists": { "zh-CN": "已存在同名项目", "zh-TW": "已存在同名項目", en: "An item with this name already exists", ko: "같은 이름이 이미 있습니다", ru: "Элемент с таким именем уже существует" },
  "md.invalidName": { "zh-CN": "名称无效", "zh-TW": "名稱無效", en: "Invalid name", ko: "잘못된 이름", ru: "Недопустимое имя" },
  "md.forbidden": { "zh-CN": "没有权限", "zh-TW": "沒有權限", en: "Not allowed", ko: "권한 없음", ru: "Нет доступа" },
  "md.notFound": { "zh-CN": "项目已不存在", "zh-TW": "項目已不存在", en: "No longer exists", ko: "더 이상 존재하지 않습니다", ru: "Больше не существует" },
  "md.closeFile": { "zh-CN": "关闭文件", "zh-TW": "關閉檔案", en: "Close file", ko: "파일 닫기", ru: "Закрыть файл" },
  "md.saveFile": { "zh-CN": "保存文件", "zh-TW": "儲存檔案", en: "Save file", ko: "파일 저장", ru: "Сохранить файл" },
  "md.discardChanges": { "zh-CN": "舍弃更改？", "zh-TW": "捨棄變更？", en: "Discard changes?", ko: "변경 사항을 버릴까요?", ru: "Отменить изменения?" },
  "md.yes": { "zh-CN": "是", "zh-TW": "是", en: "Yes", ko: "예", ru: "Да" },
  "md.no": { "zh-CN": "否", "zh-TW": "否", en: "No", ko: "아니요", ru: "Нет" },
};

export function label(locale: string, key: string): string {
  const entry = LABELS[key];
  if (!entry) return key;
  return entry[locale] ?? entry.en ?? key;
}
