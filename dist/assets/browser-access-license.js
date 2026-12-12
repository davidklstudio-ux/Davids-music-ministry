(() => {
  'use strict';
  const publicKey = {
    kty: 'RSA', alg: 'RS256', use: 'sig', kid: 'dmm-player-2026-11',
    n: 'zPw7imHCr8alBrDOyraXMefoS8edMRju5MTstPACB_UfOY3aGK9Lfqm9Gxlz62QOZY8Z90ARTB_PATGjcy5_6Ab28gyZ2zR4s76vCcoFIk6wqR16vMOaq_PP-HUoYcjCYh0VVSrwJtYukDJnuqGo-Y9EsCt0rvt51a661fWFBYhgvaOp2u3uf1m3HsBCrsCw3syYsDxoOHlUFMn39MNAzUU_HGpFhGjKP3TSWP5ZchX9npDJBnIbWZtfs3-ezO-9l2pbDsRsS3FrxGZvBkFW5W1sYjAM1nO-OB0Lw7W4b8hsxL8Qd7Li8Y-XQcJ_JTVtC32BqmPoF_ij3KdDktspUQ',
    e: 'AQAB',
  };
  const issuer = 'https://suzkeuxivqsememebout.supabase.co/functions/v1/software-access';
  const audience = 'dmm-aus-player';
  const clockSkew = 30;
  const maxLeaseSeconds = 24 * 60 * 60;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  const decode = part => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), value => value.charCodeAt(0));
  const json = part => JSON.parse(decoder.decode(decode(part)));

  function createVerifier(key = publicKey, webcrypto = globalThis.crypto) {
    let imported;
    return async (token, deviceId, account, now = Math.floor(Date.now() / 1000)) => {
      if (!webcrypto?.subtle || typeof token !== 'string' || token.length > 4096 || !/^[0-9a-f]{32}$/.test(deviceId)) return null;
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
      try {
        const [header, payload, signature] = token.split('.');
        const { alg, typ, kid } = json(header);
        if (alg !== 'RS256' || typ !== 'JWT' || kid !== key.kid) return null;
        const claims = json(payload);
        const { iss, aud, sub, email, device_id: device, iat, nbf, exp } = claims;
        if (iss !== issuer || aud !== audience || !uuid.test(sub) || device !== deviceId) return null;
        if (typeof email !== 'string' || email.length > 254 || email !== email.toLowerCase() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
        if (account && (sub !== account.id || email !== account.email)) return null;
        if (![iat, nbf, exp].every(Number.isSafeInteger) || nbf !== iat || iat > now + clockSkew || exp <= now || exp <= iat || exp - iat > maxLeaseSeconds) return null;
        imported ??= webcrypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
        const valid = await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', await imported, decode(signature), encoder.encode(header + '.' + payload));
        return valid ? { expiresAt: exp * 1000 } : null;
      } catch { return null; }
    };
  }
  globalThis.verifyBrowserAccessLicense = createVerifier();
  if (typeof module !== 'undefined' && module.exports) module.exports = { createVerifier, publicKey };
})();
