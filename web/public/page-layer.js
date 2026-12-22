/* global parent */
// The page layer of an agent page (notes spec, section 5.5). The page frame
// loads this file with its nonce, at the top of each page. Notes issue 07
// puts the real layer here. Until then it only tells the app that it ran:
// the browser test of the page frame waits for this message.
parent.postMessage({ source: "agents-page-layer", type: "ready" }, "*")
