const box = document.getElementById('o'), status = document.getElementById('s');
chrome.storage.sync.get({ origins: ['http://localhost:4000'] }, v => { box.value = v.origins.join('\n'); });
document.getElementById('b').addEventListener('click', () => {
  const origins = box.value.split(/\s+/).map(s => { try { return new URL(s.trim()).origin; } catch { return null; } }).filter(Boolean);
  chrome.storage.sync.set({ origins }, () => { box.value = origins.join('\n'); status.textContent = 'Saved. Reload open tabs.'; });
});
