import { useState } from 'react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';

const CHOICES: { id: Settings['botNotifications']; title: string; body: string }[] = [
  { id: 'off', title: 'Off', body: 'Only finished work goes to the webhook.' },
  { id: 'scheduled', title: 'Scheduled', body: 'Steps waiting for your OK, reminders, and what Chief reports after a scheduled run.' },
  { id: 'all', title: 'Everything', body: 'Also whenever Chief reports on agents, and usage limits.' },
];

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Settings › Bots and n8n › Bot webhook: send Chief's notifications to the bot too. */
export function BotNotifySettings({ app }: { app: AppState }) {
  const [note, setNote] = useState('');
  const mode = app.settings.botNotifications;
  const set = async (v: Settings['botNotifications']) => {
    setNote('');
    try {
      await api('POST', '/settings', { botNotifications: v });
    } catch (e: any) {
      setNote(e.message);
    }
  };
  const test = async () => {
    setNote('');
    try {
      await api('POST', '/botwebhook', { action: 'test-notice' });
      setNote('Test sent: the bot should have received a notification saying “Test notification from Chief”.');
    } catch (e: any) {
      setNote(e.message);
    }
  };
  const recent = [...(app.botNotices ?? [])].reverse().slice(0, 10);
  return (
    <div className="bot-notify">
      <b>Bot notifications</b>
      <p className="hint">
        Send Chief’s notifications to the webhook too, so your bot hears when something waits for your OK. The bot gets the same short line your phone does. For a step waiting for your OK it learns
        only who is waiting and in which project, not what the step is, and it still can’t approve anything.
      </p>
      <div className="choices phone-choices">
        {CHOICES.map((c) => (
          <button key={c.id} className={`choice ${mode === c.id ? 'on' : ''}`} onClick={() => set(c.id)}>
            <b>{c.title}</b>
            <span>{c.body}</span>
          </button>
        ))}
      </div>
      <div className="bot-hook-btns">
        <button className="btn ghost small" onClick={test}>
          Send test notification
        </button>
        {note && <span className="muted">{note}</span>}
      </div>
      {recent.length > 0 && (
        <div className="bot-log">
          {recent.map((b) => (
            <div key={b.id} title={b.text}>
              <span className="muted">{when(b.at)}</span>
              <b>{b.kind}</b>
              <span className="grow">{b.title}</span>
              <span className={`bot-st ${b.webhook.status === 'sent' ? 'done' : b.webhook.status === 'failed' ? 'failed' : 'pending'}`} title={b.webhook.lastError ?? ''}>
                {b.webhook.status === 'sent'
                  ? 'sent'
                  : b.webhook.status === 'failed'
                    ? `not sent${b.webhook.code ? ` (${b.webhook.code})` : ''}`
                    : b.webhook.status === 'off'
                      ? 'no webhook'
                      : 'sending'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
