const timeZone = 'America/New_York';
function easternInput(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
function easternInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Choose a date and time in Eastern time.');
  const base = Date.parse(`${value}:00Z`);
  const matches = [4, 5].map(hours => new Date(base + hours * 3600000))
    .filter(date => Number.isFinite(date.getTime()) && easternInput(date) === value);
  if (!matches.length) throw new Error('This Eastern date or time does not exist. Choose another time.');
  if (matches.length > 1) throw new Error('This time occurs twice when daylight saving time ends. Choose a time after 2 AM.');
  return matches[0].toISOString();
}
module.exports = { easternInput, easternInstant };
