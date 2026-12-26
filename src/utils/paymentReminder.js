/**
 * Fill WhatsApp / SMS template placeholders for leads, customers, and invoice payment reminders.
 */
export function fillTemplateText(content, { lead, invoice, latest, companySettings, dueDays = 0 } = {}) {
  const customerName = lead?.customerName || invoice?.customerName || latest?.customerName || '';
  const contact = lead?.contact || invoice?.customerContact || invoice?.contact || '';
  const city = lead?.city || invoice?.customerCity || '';
  const product = lead?.product || (latest?.items || []).map(i => i?.name).filter(Boolean).join(', ') || '';
  const totalNum = Math.round(parseFloat(latest?.totalAmount ?? invoice?.totalAmount) || 0);
  const paidNum = Math.round(parseFloat(latest?.receivedAmount ?? invoice?.receivedAmount) || 0);
  const pendingNum = Math.max(0, totalNum - paidNum);
  const upiId = companySettings?.upiId || '';
  const company = companySettings?.name || '';
  const orderValue = lead?.orderValue ?? (totalNum || '');

  return String(content || '')
    .replace(/\{\{customerName\}\}/g, customerName)
    .replace(/\{\{customer\}\}/g, customerName)
    .replace(/\{\{product\}\}/g, product)
    .replace(/\{\{orderValue\}\}/g, String(orderValue))
    .replace(/\{\{city\}\}/g, city)
    .replace(/\{\{contact\}\}/g, contact)
    .replace(/\{\{company\}\}/g, company)
    .replace(/\{\{invoiceNo\}\}/g, invoice?.invoiceNumber || '')
    .replace(/\{\{totalAmount\}\}/g, totalNum ? `₹${totalNum.toLocaleString('en-IN')}` : '')
    .replace(/\{\{paidAmount\}\}/g, `₹${paidNum.toLocaleString('en-IN')}`)
    .replace(/\{\{pendingAmount\}\}/g, `₹${pendingNum.toLocaleString('en-IN')}`)
    .replace(/\{\{dueDays\}\}/g, String(Math.max(0, Number(dueDays) || 0)))
    .replace(/\{\{upiId\}\}/g, upiId);
}

/**
 * Build a WhatsApp payment reminder message using a saved 'Reminder' template if present,
 * or a clean default reminder including Invoice #, Balance Due, and Company UPI ID.
 */
export function buildPaymentReminderMessage({ inv, latest, companySettings, messageTemplates = [], dueDays = 0 } = {}) {
  const customTpl = (Array.isArray(messageTemplates) ? messageTemplates : []).find(
    t => t?.category === 'Reminder' || /\{\{(invoiceNo|pendingAmount)\}\}/.test(t?.content || t?.message || '')
  );
  if (customTpl) {
    return fillTemplateText(customTpl.content || customTpl.message || '', {
      invoice: inv,
      latest,
      companySettings,
      dueDays,
    });
  }

  const total = Math.round(parseFloat(latest?.totalAmount ?? inv?.totalAmount) || 0);
  const received = Math.round(parseFloat(latest?.receivedAmount ?? inv?.receivedAmount) || 0);
  const due = Math.max(0, total - received);
  const comp = companySettings?.name || 'our team';
  const upi = companySettings?.upiId ? `\n• UPI ID: *${companySettings.upiId}*` : '';
  const ageLine = dueDays > 0 ? ` (${dueDays}d open)` : '';

  return (
    `Hello ${inv?.customerName || 'Sir/Madam'},\n` +
    `Gentle payment reminder from *${comp}* for Invoice *${inv?.invoiceNumber || ''}*${ageLine}.\n` +
    `• Invoice Total: ₹${total.toLocaleString('en-IN')}\n` +
    `${received > 0 ? `• Received: ₹${received.toLocaleString('en-IN')}\n` : ''}` +
    `• *Balance Due: ₹${due.toLocaleString('en-IN')}*${upi}\n\n` +
    `Kindly share payment confirmation once processed. Thank you!`
  );
}
