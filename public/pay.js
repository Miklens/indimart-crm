(() => {
  const params = new URLSearchParams(window.location.search);
  const rawPa = (params.get('pa') || '').replace(/\s+/g, '');
  const rawPn = (params.get('pn') || 'Merchant').trim().slice(0, 80);
  const rawAm = parseFloat(params.get('am') || '0');
  const rawTn = (params.get('tn') || 'Invoice Payment').trim().slice(0, 80);

  const isValidUpi = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(rawPa);

  const payeeEl = document.getElementById('payeeName');
  const noteEl = document.getElementById('invoiceNote');
  const amtEl = document.getElementById('amountDisplay');
  const upiEl = document.getElementById('upiIdText');
  const copyBtn = document.getElementById('copyBtn');
  const actionArea = document.getElementById('actionArea');
  const errorBox = document.getElementById('errorBox');

  payeeEl.textContent = rawPn || 'Merchant';
  noteEl.textContent = rawTn ? `Ref: ${rawTn}` : 'Proforma Invoice';
  amtEl.textContent = rawAm > 0
    ? `₹${rawAm.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : 'Enter amount in UPI app';
  upiEl.textContent = rawPa || '—';

  if (!isValidUpi) {
    actionArea.hidden = true;
    errorBox.hidden = false;
    return;
  }

  const queryParts = [
    `pa=${encodeURIComponent(rawPa)}`,
    `pn=${encodeURIComponent(rawPn)}`,
    'cu=INR',
    `tn=${encodeURIComponent(rawTn)}`,
  ];
  if (rawAm > 0 && Number.isFinite(rawAm)) {
    queryParts.push(`am=${rawAm.toFixed(2)}`);
  }
  const qs = queryParts.join('&');
  const upiUri = `upi://pay?${qs}`;

  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);

  const anyBtn = document.getElementById('anyUpiBtn');
  const gpayBtn = document.getElementById('gpayBtn');
  const phonepeBtn = document.getElementById('phonepeBtn');
  const paytmBtn = document.getElementById('paytmBtn');

  if (isAndroid) {
    anyBtn.href = `intent://pay?${qs}#Intent;scheme=upi;end`;
    gpayBtn.href = `intent://upi/pay?${qs}#Intent;scheme=tez;package=com.google.android.apps.nbu.paisa.user;end`;
    phonepeBtn.href = `intent://pay?${qs}#Intent;scheme=phonepe;package=com.phonepe.app;end`;
    paytmBtn.href = `intent://pay?${qs}#Intent;scheme=paytmmp;package=net.one97.paytm;end`;
  } else {
    anyBtn.href = upiUri;
    gpayBtn.href = `tez://upi/pay?${qs}`;
    phonepeBtn.href = `phonepe://pay?${qs}`;
    paytmBtn.href = `paytmmp://pay?${qs}`;
  }

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(rawPa);
      copyBtn.textContent = '✓ Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy UPI'; }, 2000);
    } catch {
      copyBtn.textContent = rawPa;
    }
  });

  // On mobile devices, attempt immediate UPI chooser launch once
  if (/Android|iPhone|iPad|iPod/i.test(ua)) {
    setTimeout(() => {
      window.location.href = isAndroid ? anyBtn.href : upiUri;
    }, 150);
  }
})();
