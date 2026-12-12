import { createContext, useContext } from 'react';

export const AppUIContext = createContext({
  openCustomer360: () => {},
  openLead: () => {},
  openInvoice: () => {},
  pendingLeadId: null,
  clearPendingLeadId: () => {},
  pendingInvoiceNo: null,
  clearPendingInvoiceNo: () => {},
});

export function useAppUI() {
  return useContext(AppUIContext);
}
