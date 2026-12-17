import { useState, useRef, useEffect } from 'react';
import { Check, ChevronDown, Users } from 'lucide-react';
import {
  parseSalesPersons,
  formatSalesPersons,
  getSalesPersonEntries,
} from '../utils/salesTeam';

/**
 * Reusable single- or multi-rep selector that stores values as a canonical
 * comma-separated string (e.g. "Pavan, Rahul") for seamless Firebase & Google Sheets sync.
 *
 * - Default mode (`compact={false}`): renders clickable multi-select pills + split indicator.
 * - Compact mode (`compact={true}`): renders a compact table/toolbar pill button with a popover checklist.
 */
export default function SalesPersonSelector({
  value = '',
  onChange,
  teamMembers = [],
  compact = false,
  placeholder = 'Unassigned',
  title = 'Assign 1 or more sales reps (splits sale value equally)',
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  const selectedList = parseSalesPersons(value);
  const selectedLower = new Set(selectedList.map(n => n.toLowerCase()));

  // Include active team members + any legacy/inactive rep currently selected on this record
  const options = [];
  const seenLower = new Set();
  (Array.isArray(teamMembers) ? teamMembers : []).forEach(m => {
    const name = String(m?.name || '').trim();
    if (!name) return;
    const low = name.toLowerCase();
    if (seenLower.has(low)) return;
    if (m.active !== false || selectedLower.has(low)) {
      seenLower.add(low);
      options.push(m);
    }
  });
  selectedList.forEach(name => {
    const low = name.toLowerCase();
    if (!seenLower.has(low)) {
      seenLower.add(low);
      options.push({ id: `sel_${low}`, name, color: '#38bdf8', active: true });
    }
  });

  useEffect(() => {
    if (!compact || !open) return undefined;
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [compact, open]);

  const toggleRep = (repName) => {
    const low = repName.toLowerCase();
    const next = selectedLower.has(low)
      ? selectedList.filter(n => n.toLowerCase() !== low)
      : [...selectedList, repName];
    onChange?.(formatSalesPersons(next));
  };

  const entries = getSalesPersonEntries(value, teamMembers);
  const sharePct = selectedList.length > 1 ? Math.round((100 / selectedList.length) * 10) / 10 : 100;

  if (compact) {
    return (
      <div ref={wrapRef} style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }}>
        <button
          type="button"
          className="table-inline-select"
          onClick={() => setOpen(o => !o)}
          title={title}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 5,
            cursor: 'pointer',
            textAlign: 'left',
            fontWeight: 700,
            paddingRight: '0.45rem',
            minWidth: 112,
            maxWidth: '100%',
            color: entries[0]?.color || 'var(--text-dim)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {entries.length === 0 ? (
              <span style={{ color: 'var(--text-dim)', fontWeight: 500 }}>{placeholder}</span>
            ) : entries.length === 1 ? (
              entries[0].name
            ) : (
              <>
                <Users size={11} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {entries.map(e => e.name).join(', ')}
                </span>
              </>
            )}
          </span>
          <ChevronDown size={12} style={{ flexShrink: 0, opacity: 0.7 }} />
        </button>

        {open && (
          <div
            style={{
              position: 'absolute',
              top: 'calc(100% + 4px)',
              left: 0,
              zIndex: 1300,
              minWidth: 205,
              maxWidth: 'min(260px, 85vw)',
              background: 'var(--bg-card)',
              border: '1px solid var(--glass-border-strong, var(--glass-border))',
              borderRadius: '0.65rem',
              padding: '0.45rem',
              boxShadow: '0 14px 36px rgba(0,0,0,0.45)',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ fontSize: '0.64rem', color: 'var(--text-dim)', fontWeight: 700, padding: '2px 4px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Select 1+ Reps</span>
              {selectedList.length > 1 && (
                <span style={{ color: '#10b981' }}>{sharePct}% each</span>
              )}
            </div>
            {options.map(m => {
              const checked = selectedLower.has(m.name.toLowerCase());
              return (
                <button
                  key={m.id || m.name}
                  type="button"
                  onClick={() => toggleRep(m.name)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '0.35rem 0.45rem',
                    borderRadius: '0.45rem',
                    border: `1px solid ${checked ? `${m.color}55` : 'transparent'}`,
                    background: checked ? `${m.color}1e` : 'transparent',
                    color: 'var(--text-main)',
                    fontSize: '0.78rem',
                    fontWeight: checked ? 700 : 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                    width: '100%',
                  }}
                >
                  <span style={{
                    width: 15,
                    height: 15,
                    borderRadius: 4,
                    border: `1.5px solid ${checked ? m.color : 'var(--glass-border)'}`,
                    background: checked ? m.color : 'transparent',
                    color: '#fff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}>
                    {checked && <Check size={10} strokeWidth={3} />}
                  </span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {m.name}
                  </span>
                </button>
              );
            })}
            {selectedList.length > 0 && (
              <button
                type="button"
                onClick={() => { onChange?.(''); setOpen(false); }}
                style={{
                  marginTop: 2,
                  padding: '0.28rem 0.45rem',
                  borderRadius: '0.4rem',
                  border: '1px solid var(--glass-border)',
                  background: 'var(--bg-input)',
                  color: 'var(--text-dim)',
                  fontSize: '0.7rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Clear (Unassigned)
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
        {options.map(m => {
          const checked = selectedLower.has(m.name.toLowerCase());
          return (
            <button
              key={m.id || m.name}
              type="button"
              onClick={() => toggleRep(m.name)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '0.32rem 0.65rem',
                borderRadius: 999,
                border: `1.5px solid ${checked ? m.color : 'var(--glass-border)'}`,
                background: checked ? `${m.color}22` : 'var(--bg-input)',
                color: checked ? m.color : 'var(--text-dim)',
                fontSize: '0.76rem',
                fontWeight: checked ? 700 : 600,
                cursor: 'pointer',
                transition: 'all 0.14s ease',
              }}
            >
              <span style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                border: `1.5px solid ${checked ? m.color : 'var(--glass-border)'}`,
                background: checked ? m.color : 'transparent',
                color: '#fff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}>
                {checked && <Check size={9} strokeWidth={3} />}
              </span>
              <span>{m.name}</span>
            </button>
          );
        })}
        {selectedList.length > 0 && (
          <button
            type="button"
            onClick={() => onChange?.('')}
            style={{
              padding: '0.28rem 0.55rem',
              borderRadius: 999,
              border: '1px dashed var(--glass-border)',
              background: 'transparent',
              color: 'var(--text-dim)',
              fontSize: '0.7rem',
              cursor: 'pointer',
            }}
          >
            Unassign
          </button>
        )}
      </div>
      {selectedList.length > 1 && (
        <div style={{ fontSize: '0.7rem', color: '#10b981', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
          <Users size={11} /> Shared across {selectedList.length} reps — sale value &amp; commission split {sharePct}% each
        </div>
      )}
    </div>
  );
}
