/* Disposable eval worker. Served with its own CSP by the service worker:
 * default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'.
 * That policy is what keeps eval'd code off the network. The page terminates this
 * worker after 5 s or as soon as it answers. */
self.onmessage = async function (event) {
  var code = event.data && typeof event.data.code === 'string' ? event.data.code : '';
  try {
    // Indirect eval: runs in global scope like a console, not in this closure.
    var value = (0, eval)(code);
    // A returned promise (for example fetch(...) rejected by connect-src 'none') is
    // awaited so the result shown is the settled value, not an empty object.
    if (value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function') {
      value = await value;
    }
    var text;
    if (typeof value === 'string') text = value;
    else if (typeof value === 'undefined') text = 'undefined';
    else if (typeof value === 'function') text = 'function ' + (value.name || '(anonymous)') + '()';
    else {
      try {
        text = JSON.stringify(value);
      } catch (e) {
        text = String(value);
      }
      if (text === undefined) text = String(value);
    }
    self.postMessage({ ok: true, value: text });
  } catch (err) {
    self.postMessage({ ok: false, value: err && err.message ? err.message : String(err) });
  }
};
