import { useState, useMemo } from 'react';
import {
  NotebookPen, Plus, Save, Pin, PinOff, Edit3, Trash2, Check, X,
  Search, Package, MessageSquareText, Clock, Sparkles,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { appConfirm } from '../utils/dialogBus';
import { getCustomerProfileId } from '../utils/customerPricing';
import { getNotesForCustomer } from '../utils/customerProfiles';

const NOTE_CATEGORIES = [
  { id: 'Discussion', label: 'Discussion', color: '#8b5cf6' },
  { id: 'Product',    label: 'Product Info', color: '#10b981' },
  { id: 'Pricing',    label: 'Pricing', color: '#38bdf8' },
  { id: 'Delivery',   label: 'Delivery', color: '#f59e0b' },
  { id: 'Payment',    label: 'Payment', color: '#f43f5e' },
  { id: 'General',    label: 'General', color: '#94a3b8' },
];

const CATEGORY_MAP = Object.fromEntries(NOTE_CATEGORIES.map(c => [c.id, c]));

function formatNoteTimestamp(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function CustomerNotepadCard({
  customerId = '',
  contact = '',
  customerName = '',
  city = '',
  state = '',
  productSuggestions = [],
  compact = false,
}) {
  const {
    customerNotes,
    products,
    saveCustomerScratchpad,
    saveCustomerNote,
    deleteCustomerNote,
    togglePinCustomerNote,
    showBanner,
  } = useApp();

  const resolvedCustomerId = useMemo(
    () => (customerId && !/^c_0+$/.test(customerId))
      ? customerId
      : getCustomerProfileId({ contact, customerName }),
    [customerId, contact, customerName]
  );

  const allCustNotes = useMemo(
    () => getNotesForCustomer(customerNotes, { customerId: resolvedCustomerId, contact, customerName }),
    [customerNotes, resolvedCustomerId, contact, customerName]
  );

  const scratchpadDoc = useMemo(
    () => allCustNotes.find(n => n.noteType === 'scratchpad' || String(n.id || '').startsWith('pad_')) || null,
    [allCustNotes]
  );

  const discussionNotes = useMemo(() => {
    return allCustNotes
      .filter(n => n.noteType !== 'scratchpad' && !String(n.id || '').startsWith('pad_'))
      .slice()
      .sort((a, b) => {
        if (Boolean(b.pinned) !== Boolean(a.pinned)) return b.pinned ? 1 : -1;
        return new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime();
      });
  }, [allCustNotes]);

  const savedScratchpadText = scratchpadDoc?.content || '';
  const [scratchDraft, setScratchDraft] = useState(null);
  const currentScratchValue = scratchDraft !== null ? scratchDraft : savedScratchpadText;
  const scratchDirty = scratchDraft !== null && scratchDraft !== savedScratchpadText;
  const [savingScratch, setSavingScratch] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState(null);
  const [noteForm, setNoteForm] = useState({
    category: 'Discussion',
    productName: '',
    title: '',
    content: '',
    pinned: false,
  });
  const [savingNote, setSavingNote] = useState(false);

  const [catFilter, setCatFilter] = useState('all');
  const [noteSearch, setNoteSearch] = useState('');

  const productOptions = useMemo(() => {
    const seen = new Set();
    const list = [];
    [...productSuggestions, ...products.map(p => p?.name)].forEach(raw => {
      const clean = String(raw || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(clean);
    });
    return list;
  }, [productSuggestions, products]);

  const filteredNotes = useMemo(() => {
    const q = noteSearch.trim().toLowerCase();
    return discussionNotes.filter(n => {
      if (catFilter === 'pinned' && !n.pinned) return false;
      if (catFilter !== 'all' && catFilter !== 'pinned' && n.category !== catFilter) return false;
      if (!q) return true;
      return (
        String(n.title || '').toLowerCase().includes(q) ||
        String(n.content || '').toLowerCase().includes(q) ||
        String(n.productName || '').toLowerCase().includes(q) ||
        String(n.category || '').toLowerCase().includes(q)
      );
    });
  }, [discussionNotes, catFilter, noteSearch]);

  const handleSaveScratchpad = async () => {
    if (!resolvedCustomerId) {
      showBanner('⚠️ Customer name or phone is required to save notes.', 'warning');
      return;
    }
    setSavingScratch(true);
    try {
      await saveCustomerScratchpad({
        customerId: resolvedCustomerId,
        contact,
        customerName,
        city,
        state,
        content: currentScratchValue,
      });
      setScratchDraft(null);
      showBanner('📝 Customer notepad saved & synced!', 'success');
    } catch (err) {
      showBanner(`❌ Failed to save notepad: ${err?.message || 'Error'}`, 'error');
    } finally {
      setSavingScratch(false);
    }
  };

  const openNewNote = () => {
    setEditingNoteId(null);
    setNoteForm({
      category: 'Discussion',
      productName: '',
      title: '',
      content: '',
      pinned: false,
    });
    setComposerOpen(true);
  };

  const openEditNote = (note) => {
    setEditingNoteId(note.id);
    setNoteForm({
      category: note.category || 'Discussion',
      productName: note.productName || '',
      title: note.title || '',
      content: note.content || '',
      pinned: Boolean(note.pinned),
    });
    setComposerOpen(true);
  };

  const handleSaveDiscussionNote = async (e) => {
    e.preventDefault();
    if (!noteForm.content.trim()) {
      showBanner('⚠️ Please enter note details before saving.', 'warning');
      return;
    }
    setSavingNote(true);
    try {
      await saveCustomerNote({
        id: editingNoteId || '',
        customerId: resolvedCustomerId,
        contact,
        customerName,
        city,
        state,
        ...noteForm,
      });
      showBanner(editingNoteId ? '✅ Discussion note updated' : '📝 Discussion note saved', 'success');
      setComposerOpen(false);
      setEditingNoteId(null);
      setNoteForm({ category: 'Discussion', productName: '', title: '', content: '', pinned: false });
    } catch (err) {
      showBanner(`❌ Failed to save note: ${err?.message || 'Error'}`, 'error');
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async (note) => {
    if (!(await appConfirm({ title: 'Delete Note', message: `Delete this ${note.category || 'customer'} note?`, confirmLabel: 'Delete', tone: 'danger' }))) return;
    try {
      await deleteCustomerNote(note.id);
      showBanner('🗑️ Note deleted', 'info');
    } catch (err) {
      showBanner(`❌ Failed to delete note: ${err?.message || 'Error'}`, 'error');
    }
  };

  const handleTogglePin = async (note) => {
    try {
      await togglePinCustomerNote(note.id);
    } catch (err) {
      showBanner(`❌ Could not update pin: ${err?.message || 'Error'}`, 'error');
    }
  };

  const totalNotesCount = discussionNotes.length + (savedScratchpadText.trim() ? 1 : 0);
  const datalistId = `notepad-prod-list-${resolvedCustomerId || 'cust'}`;

  return (
    <div
      id="customer-notepad-section"
      className={compact ? undefined : 'glass-card'}
      style={compact
        ? {
            background: 'var(--bg-card2)',
            borderRadius: '0.75rem',
            border: '1px solid var(--glass-border)',
            padding: '0.9rem',
            minWidth: 0,
          }
        : { marginTop: '1rem', minWidth: 0 }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <h4 style={{ margin: 0, fontSize: compact ? '0.86rem' : '0.95rem', color: '#a78bfa', display: 'flex', alignItems: 'center', gap: 6 }}>
          <NotebookPen size={15} />
          <span>Customer Notepad</span>
          {totalNotesCount > 0 && (
            <span style={{
              fontSize: '0.66rem',
              background: 'rgba(139, 92, 246, 0.18)',
              color: '#c4b5fd',
              padding: '1px 7px',
              borderRadius: 999,
              fontWeight: 800,
              border: '1px solid rgba(139, 92, 246, 0.3)',
            }}>
              {totalNotesCount}
            </span>
          )}
        </h4>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => (composerOpen ? setComposerOpen(false) : openNewNote())}
          style={{
            fontSize: '0.72rem',
            padding: '3px 10px',
            minHeight: 28,
            borderColor: 'rgba(139, 92, 246, 0.35)',
            color: '#c4b5fd',
          }}
        >
          {composerOpen ? <><X size={12} /> Close</> : <><Plus size={12} /> Add Discussion Note</>}
        </button>
      </div>

      {/* Quick Scratchpad */}
      <div style={{
        background: 'var(--bg-input)',
        border: `1px solid ${scratchDirty ? 'rgba(139, 92, 246, 0.55)' : 'var(--glass-border)'}`,
        borderRadius: '0.7rem',
        overflow: 'hidden',
        marginBottom: '0.85rem',
        transition: 'border-color 0.2s ease, box-shadow 0.2s ease',
        boxShadow: scratchDirty ? '0 0 0 2px rgba(139, 92, 246, 0.14)' : 'none',
      }}>
        <div style={{
          height: 3,
          background: 'linear-gradient(90deg, #8b5cf6 0%, #10b981 55%, #38bdf8 100%)',
        }} />
        <div style={{ padding: '0.6rem 0.75rem 0.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-dim)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={11} style={{ color: '#a78bfa' }} /> Quick Scratchpad
            </span>
            {scratchDirty ? (
              <span style={{ fontSize: '0.66rem', fontWeight: 700, color: '#fbbf24' }}>● Unsaved changes</span>
            ) : scratchpadDoc?.updatedAt ? (
              <span style={{ fontSize: '0.65rem', color: 'var(--text-dim)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <Check size={10} style={{ color: '#10b981' }} /> Saved {formatNoteTimestamp(scratchpadDoc.updatedAt)}
              </span>
            ) : null}
          </div>
          <textarea
            rows={3}
            value={currentScratchValue}
            onChange={e => setScratchDraft(e.target.value)}
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && scratchDirty && !savingScratch) {
                e.preventDefault();
                handleSaveScratchpad();
              }
            }}
            placeholder="Write anything important about this customer, product requirements, sample feedback, payment terms, transport preferences, or reminders..."
            style={{
              width: '100%',
              background: 'transparent',
              border: 'none',
              boxShadow: 'none',
              padding: '0.2rem 0',
              fontSize: '0.82rem',
              lineHeight: 1.5,
              resize: 'vertical',
              minHeight: 74,
              color: 'var(--text-main)',
            }}
          />
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.5rem',
            paddingTop: '0.45rem',
            marginTop: '0.25rem',
            borderTop: '1px dashed var(--glass-border)',
            flexWrap: 'wrap',
          }}>
            <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)' }}>
              {currentScratchValue.length > 0 ? `${currentScratchValue.length} chars · Ctrl+Enter to save` : 'Synced to Firebase & Google Sheets'}
            </span>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              {scratchDirty && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setScratchDraft(null)}
                  disabled={savingScratch}
                  style={{ fontSize: '0.7rem', padding: '3px 9px', minHeight: 26 }}
                >
                  Discard
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveScratchpad}
                disabled={savingScratch || !scratchDirty}
                style={{ fontSize: '0.72rem', padding: '3px 11px', minHeight: 26 }}
              >
                <Save size={12} /> {savingScratch ? 'Saving...' : 'Save Notepad'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Add / Edit Discussion Note Composer */}
      {composerOpen && (
        <form
          onSubmit={handleSaveDiscussionNote}
          style={{
            background: 'rgba(139, 92, 246, 0.06)',
            border: '1px solid rgba(139, 92, 246, 0.35)',
            borderRadius: '0.7rem',
            padding: '0.8rem',
            marginBottom: '0.85rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.6rem',
          }}
        >
          <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#c4b5fd', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{editingNoteId ? 'Edit Discussion Note' : 'New Customer / Product Discussion'}</span>
          </div>

          {/* Category pills */}
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {NOTE_CATEGORIES.map(cat => {
              const active = noteForm.category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setNoteForm(f => ({ ...f, category: cat.id }))}
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: 999,
                    cursor: 'pointer',
                    border: `1px solid ${active ? cat.color : 'var(--glass-border)'}`,
                    background: active ? `${cat.color}28` : 'var(--bg-input)',
                    color: active ? cat.color : 'var(--text-dim)',
                    transition: 'all 0.15s',
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>

          <datalist id={datalistId}>
            {productOptions.map(name => <option key={name} value={name} />)}
          </datalist>

          <div className="form-row" style={{ gap: '0.5rem' }}>
            <div>
              <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', fontWeight: 700, display: 'block', marginBottom: 3 }}>
                TOPIC / HEADING (OPTIONAL)
              </label>
              <input
                placeholder="e.g. Call summary, trial feedback..."
                value={noteForm.title}
                onChange={e => setNoteForm(f => ({ ...f, title: e.target.value }))}
                style={{ fontSize: '0.78rem', padding: '0.45rem 0.65rem' }}
              />
            </div>
            <div>
              <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', fontWeight: 700, display: 'block', marginBottom: 3 }}>
                PRODUCT (OPTIONAL)
              </label>
              <input
                list={datalistId}
                placeholder="Link product discussed..."
                value={noteForm.productName}
                onChange={e => setNoteForm(f => ({ ...f, productName: e.target.value }))}
                style={{ fontSize: '0.78rem', padding: '0.45rem 0.65rem' }}
              />
            </div>
          </div>

          <div>
            <label style={{ fontSize: '0.66rem', color: 'var(--text-dim)', fontWeight: 700, display: 'block', marginBottom: 3 }}>
              DISCUSSION / NOTE DETAILS *
            </label>
            <textarea
              required
              rows={3}
              value={noteForm.content}
              onChange={e => setNoteForm(f => ({ ...f, content: e.target.value }))}
              placeholder="Type important points discussed, product usage details, price commitments, next action..."
              style={{ fontSize: '0.8rem', padding: '0.55rem 0.7rem', resize: 'vertical' }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.74rem', cursor: 'pointer', color: 'var(--text-main)' }}>
              <input
                type="checkbox"
                checked={noteForm.pinned}
                onChange={e => setNoteForm(f => ({ ...f, pinned: e.target.checked }))}
              />
              <Pin size={12} style={{ color: '#f59e0b' }} />
              <span>Pin to top</span>
            </label>
            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => { setComposerOpen(false); setEditingNoteId(null); }}
                style={{ fontSize: '0.72rem', padding: '4px 10px', minHeight: 28 }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingNote}
                style={{ fontSize: '0.72rem', padding: '4px 12px', minHeight: 28 }}
              >
                <Check size={12} /> {savingNote ? 'Saving...' : (editingNoteId ? 'Update Note' : 'Save Note')}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Category Filter for Discussion Log */}
      {discussionNotes.length > 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '0.65rem' }}>
          <div style={{ position: 'relative' }}>
            <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
            <input
              value={noteSearch}
              onChange={e => setNoteSearch(e.target.value)}
              placeholder="Search customer or product notes..."
              style={{ paddingLeft: '2rem', fontSize: '0.76rem', paddingTop: '0.4rem', paddingBottom: '0.4rem' }}
            />
          </div>
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 2 }}>
            {[
              { id: 'all', label: `All (${discussionNotes.length})` },
              ...(discussionNotes.some(n => n.pinned) ? [{ id: 'pinned', label: '📌 Pinned' }] : []),
              ...NOTE_CATEGORIES.filter(c => discussionNotes.some(n => n.category === c.id)).map(c => ({ id: c.id, label: c.label })),
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCatFilter(tab.id)}
                style={{
                  fontSize: '0.66rem',
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                  border: `1px solid ${catFilter === tab.id ? '#8b5cf6' : 'var(--glass-border)'}`,
                  background: catFilter === tab.id ? 'rgba(139, 92, 246, 0.22)' : 'var(--bg-input)',
                  color: catFilter === tab.id ? '#c4b5fd' : 'var(--text-dim)',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Saved Discussion Notes List */}
      {discussionNotes.length === 0 ? (
        <div style={{
          fontSize: '0.75rem',
          color: 'var(--text-dim)',
          padding: '0.6rem 0.75rem',
          background: 'var(--bg-input)',
          borderRadius: '0.55rem',
          border: '1px dashed var(--glass-border)',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
        }}>
          <MessageSquareText size={14} style={{ color: '#a78bfa', flexShrink: 0 }} />
          <span>No discussion entries yet. Tap <strong>Add Discussion Note</strong> to log calls, product specs, or commitments.</span>
        </div>
      ) : filteredNotes.length === 0 ? (
        <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', textAlign: 'center', padding: '0.75rem' }}>
          No notes matching your filter.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {filteredNotes.map(note => {
            const catMeta = CATEGORY_MAP[note.category] || CATEGORY_MAP.Discussion;
            return (
              <div
                key={note.id}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--glass-border)',
                  borderLeft: `3px solid ${catMeta.color}`,
                  borderRadius: '0.6rem',
                  padding: '0.65rem 0.75rem',
                  minWidth: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', marginBottom: '0.35rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                    <span style={{
                      fontSize: '0.62rem',
                      fontWeight: 800,
                      padding: '1px 7px',
                      borderRadius: 999,
                      background: `${catMeta.color}20`,
                      color: catMeta.color,
                      border: `1px solid ${catMeta.color}44`,
                    }}>
                      {catMeta.label}
                    </span>
                    {note.pinned && (
                      <span style={{
                        fontSize: '0.62rem',
                        fontWeight: 800,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: 'rgba(245, 158, 11, 0.16)',
                        color: '#fbbf24',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}>
                        <Pin size={9} /> Pinned
                      </span>
                    )}
                    {note.productName && (
                      <span style={{
                        fontSize: '0.64rem',
                        fontWeight: 700,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: 'rgba(16, 185, 129, 0.14)',
                        color: '#34d399',
                        border: '1px solid rgba(16, 185, 129, 0.3)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}>
                        <Package size={10} /> {note.productName}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => handleTogglePin(note)}
                      title={note.pinned ? 'Unpin note' : 'Pin note to top'}
                      style={{ minWidth: 24, minHeight: 24, color: note.pinned ? '#fbbf24' : 'var(--text-dim)' }}
                    >
                      {note.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => openEditNote(note)}
                      title="Edit note"
                      style={{ minWidth: 24, minHeight: 24, color: 'var(--primary)' }}
                    >
                      <Edit3 size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => handleDeleteNote(note)}
                      title="Delete note"
                      style={{ minWidth: 24, minHeight: 24, color: '#ef4444' }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {note.title && (
                  <div style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-main)', marginBottom: 3, wordBreak: 'break-word' }}>
                    {note.title}
                  </div>
                )}

                <div style={{ fontSize: '0.8rem', color: 'var(--text-main)', lineHeight: 1.48, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {note.content}
                </div>

                <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', marginTop: 5, display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Clock size={10} />
                  <span>{formatNoteTimestamp(note.updatedAt || note.createdAt)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
