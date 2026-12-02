chrome.tabs.create({ url: chrome.runtime.getURL('queue.html?sync=1') }).then(() => window.close()).catch(error => {
  document.getElementById('opening').textContent = '无法打开归档页。' + error.message;
});
