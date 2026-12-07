const STORE_HOUR_DAYS = [
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
  { key: 'sun', label: 'Sunday' },
];

export const DEFAULT_STORE_HOURS: Record<string, string> = {
  mon: '10:00-20:00',
  tue: '10:00-20:00',
  wed: '10:00-20:00',
  thu: '10:00-20:00',
  fri: '10:00-20:00',
  sat: '10:00-20:00',
  sun: 'closed',
};

const STORE_HOUR_TIMES = Array.from({ length: 48 }, (_, index) => {
  const minutes = index * 30;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
});

function parseStoreHours(value: string) {
  const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(value);
  if (match && match[1] < match[2]) {
    return { opens: match[1], closes: match[2] };
  }
  return { opens: '10:00', closes: '20:00' };
}

function formatStoreTime(time: string) {
  const [hours, minutes] = time.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes).padStart(2, '0')} ${period}`;
}

export function BoutiqueOperatingHoursFields({
  hours,
  onChange,
}: {
  hours: Record<string, string>;
  onChange: (hours: Record<string, string>) => void;
}) {
  return (
    <div className="grid gap-2">
      {STORE_HOUR_DAYS.map(({ key, label }) => {
        const value = hours[key] || DEFAULT_STORE_HOURS[key];
        const isClosed = value === 'closed';
        const { opens, closes } = parseStoreHours(value);

        return (
          <div key={key} className="flex items-center gap-2 text-xs text-ink-600">
            <span className="w-20 shrink-0">{label}</span>
            <select
              aria-label={`${label} operating status`}
              value={isClosed ? 'closed' : 'open'}
              onChange={(event) => onChange({
                ...hours,
                [key]: event.target.value === 'closed' ? 'closed' : `${opens}-${closes}`,
              })}
              className="input-field w-24 py-2 text-xs"
            >
              <option value="open">Open</option>
              <option value="closed">Closed</option>
            </select>
            {!isClosed && (
              <>
                <select
                  aria-label={`${label} opening time`}
                  value={opens}
                  onChange={(event) => onChange({ ...hours, [key]: `${event.target.value}-${closes}` })}
                  className="input-field min-w-0 flex-1 py-2 text-sm"
                >
                  {STORE_HOUR_TIMES.filter((time) => time < closes).map((time) => (
                    <option key={`${key}-open-${time}`} value={time}>{formatStoreTime(time)}</option>
                  ))}
                </select>
                <span>to</span>
                <select
                  aria-label={`${label} closing time`}
                  value={closes}
                  onChange={(event) => onChange({ ...hours, [key]: `${opens}-${event.target.value}` })}
                  className="input-field min-w-0 flex-1 py-2 text-sm"
                >
                  {STORE_HOUR_TIMES.filter((time) => time > opens).map((time) => (
                    <option key={`${key}-close-${time}`} value={time}>{formatStoreTime(time)}</option>
                  ))}
                </select>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
