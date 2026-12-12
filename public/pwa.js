// The worker only supplies a static connectivity notice. Authentication and storage stay on the server.
if (window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/paw-worker.js',{scope:'/',updateViaCache:'none'}).catch(() => {
    // Registration may be disabled in a private browsing window. The normal website still works.
  });
}
