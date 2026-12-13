(() => {
  const params = new URLSearchParams(window.location.search);
  const rawPa = (params.get('pa') || '').replace(/\s+/g, '');
  const rawPn = (params.get('pn') || 'Merchant').trim().slice(0, 80);
  const rawAm = parseFloat(params.get('am') || '0');
  const rawTn = (params.get('tn') || 'Invoice Payment').trim().slice(0, 80);
  const mode = (params.get('mode') || 'personal').toLowerCase() === 'merchant' ? 'merchant' : 'personal';

  const isValidUpi = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(rawPa);

  const payeeEl = document.getElementById('payeeName');
  const noteEl = document.getElementById('invoiceNote');
  const amtEl = document.getElementById('amountDisplay');
  const copyAmtBtn = document.getElementById('copyAmtBtn');
  const actionArea = document.getElementById('actionArea');
  const errorBox = document.getElementById('errorBox');

  payeeEl.textContent = rawPn || 'Merchant';
  noteEl.textContent = rawTn ? `Ref: ${rawTn}` : 'Proforma Invoice';

  const hasAmount = rawAm > 0 && Number.isFinite(rawAm);
  const formattedAmt = hasAmount
    ? `₹${rawAm.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '';

  amtEl.textContent = hasAmount ? formattedAmt : 'Enter amount in UPI app';
  if (hasAmount) {
    copyAmtBtn.hidden = false;
  }

  if (!isValidUpi) {
    actionArea.hidden = true;
    errorBox.hidden = false;
    return;
  }

  if (hasAmount) {
    const plainAmount = rawAm % 1 === 0 ? String(Math.round(rawAm)) : rawAm.toFixed(2);
    copyAmtBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(plainAmount);
        copyAmtBtn.textContent = '✓ Copied';
        setTimeout(() => { copyAmtBtn.textContent = 'Copy Amount'; }, 2000);
      } catch {
        copyAmtBtn.textContent = plainAmount;
      }
    });
  }

  const baseParts = [
    `pa=${encodeURIComponent(rawPa)}`,
    `pn=${encodeURIComponent(rawPn)}`,
    'cu=INR',
  ];
  const qsNoAmount = baseParts.join('&');

  const withAmountParts = [
    ...baseParts,
    `tn=${encodeURIComponent(rawTn)}`,
  ];
  if (hasAmount) {
    withAmountParts.push(`am=${rawAm.toFixed(2)}`);
  }
  const qsWithAmount = withAmountParts.join('&');

  const personalBox = document.getElementById('personalBox');
  const merchantBox = document.getElementById('merchantBox');

  if (mode !== 'merchant') {
    // ── PERSONAL UPI MODE: Zero-error Copy UPI + Scannable QR (never triggers intent://) ──
    personalBox.hidden = false;
    merchantBox.hidden = true;

    const primaryCopyUpiBtn = document.getElementById('primaryCopyUpiBtn');
    const copyFeedback = document.getElementById('copyFeedback');
    const qrCard = document.getElementById('qrCard');
    const qrImg = document.getElementById('qrImg');
    const stepAmount = document.getElementById('stepAmount');
    const stepRef = document.getElementById('stepRef');

    primaryCopyUpiBtn.textContent = `Copy UPI ID: ${rawPa}`;
    stepAmount.textContent = hasAmount ? formattedAmt : 'the invoice amount';
    stepRef.textContent = rawTn ? `Ref: ${rawTn}` : 'Proforma Invoice';

    primaryCopyUpiBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(rawPa);
        primaryCopyUpiBtn.textContent = '✓ UPI ID Copied!';
        copyFeedback.textContent = '✓ Copied! Now paste in PhonePe / GPay / Paytm';
        setTimeout(() => {
          primaryCopyUpiBtn.textContent = `Copy UPI ID: ${rawPa}`;
        }, 2500);
      } catch {
        copyFeedback.textContent = `UPI ID: ${rawPa}`;
      }
    });

    // Omit am= when mode !== 'merchant' and amount > 2000 so camera scanners never trigger P2P amount blocks
    const qrPayload = hasAmount && rawAm <= 2000
      ? `upi://pay?${qsWithAmount}`
      : `upi://pay?${qsNoAmount}`;

    if (typeof window.QRCode?.toDataURL === 'function') {
      window.QRCode.toDataURL(qrPayload, { width: 320, margin: 1, errorCorrectionLevel: 'M' })
        .then((url) => {
          qrImg.src = url;
          qrCard.hidden = false;
        })
        .catch(() => {
          qrCard.hidden = true;
        });
    }
    return;
  }

  // ── MERCHANT UPI MODE: Direct intent:// links & Android auto-launch ──
  personalBox.hidden = true;
  merchantBox.hidden = false;

  const upiEl = document.getElementById('upiIdText');
  const copyBtn = document.getElementById('copyBtn');
  const appsGrid = document.getElementById('appsGrid');
  const anyBtn = document.getElementById('anyUpiBtn');
  const gpayBtn = document.getElementById('gpayBtn');
  const phonepeBtn = document.getElementById('phonepeBtn');
  const paytmBtn = document.getElementById('paytmBtn');
  const bhimBtn = document.getElementById('bhimBtn');

  upiEl.textContent = rawPa;
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(rawPa);
      copyBtn.textContent = '✓ Copied';
      setTimeout(() => { copyBtn.textContent = 'Copy UPI'; }, 2000);
    } catch {
      copyBtn.textContent = rawPa;
    }
  });

  const activeQs = qsWithAmount;
  const upiUri = `upi://pay?${activeQs}`;
  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  if (isAndroid) {
    anyBtn.href = `intent://pay?${activeQs}#Intent;scheme=upi;end`;
    phonepeBtn.href = `intent://pay?${activeQs}#Intent;scheme=phonepe;package=com.phonepe.app;end`;
    paytmBtn.href = `intent://pay?${activeQs}#Intent;scheme=paytmmp;package=net.one97.paytm;end`;
    gpayBtn.href = `intent://upi/pay?${activeQs}#Intent;scheme=tez;package=com.google.android.apps.nbu.paisa.user;end`;
    bhimBtn.href = `intent://pay?${activeQs}#Intent;scheme=upi;package=in.org.npci.upiapp;end`;

    setTimeout(() => {
      window.location.href = anyBtn.href;
    }, 150);
  } else if (isIOS) {
    gpayBtn.href = `tez://upi/pay?${activeQs}`;
    phonepeBtn.href = `phonepe://pay?${activeQs}`;
    paytmBtn.href = `paytmmp://pay?${activeQs}`;
    bhimBtn.hidden = true;
    appsGrid.style.gridTemplateColumns = 'repeat(3, 1fr)';

    anyBtn.href = '#appsGrid';
    anyBtn.textContent = 'Choose Your UPI App Below ↓';
    anyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      appsGrid.scrollIntoView({ behavior: 'smooth', block: 'center' });
      appsGrid.classList.add('highlight');
      setTimeout(() => appsGrid.classList.remove('highlight'), 1400);
    });
  } else {
    anyBtn.href = upiUri;
    gpayBtn.href = `tez://upi/pay?${activeQs}`;
    phonepeBtn.href = `phonepe://pay?${activeQs}`;
    paytmBtn.href = `paytmmp://pay?${activeQs}`;
    bhimBtn.href = `upi://pay?${activeQs}`;
  }
})();
