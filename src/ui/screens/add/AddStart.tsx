import { FileMusic, FileText, Keyboard, Lightbulb, Mic, Music, ShieldCheck, Upload } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Tr } from './strings';
import { FindSongs } from './FindSongs';

type Method = 'midi' | 'xml' | 'abc' | 'record';

interface Props {
  t: Tr;
  dragging: boolean;
  onPickAny: () => void;
  onMethod: (m: Method) => void;
}

/** Start of "Nummer toevoegen": the big drop zone and the four ways to add a song. */
export function AddStart({ t, dragging, onPickAny, onMethod }: Props) {
  const tiles: { id: Method; icon: ReactNode; title: string; body: string; where: string }[] = [
    { id: 'midi', icon: <FileMusic size={30} />, title: t('mMidiTitle'), body: t('mMidiBody'), where: t('mMidiWhere') },
    { id: 'xml', icon: <FileText size={30} />, title: t('mXmlTitle'), body: t('mXmlBody'), where: t('mXmlWhere') },
    { id: 'abc', icon: <Keyboard size={30} />, title: t('mAbcTitle'), body: t('mAbcBody'), where: t('mAbcWhere') },
    { id: 'record', icon: <Mic size={30} />, title: t('mRecTitle'), body: t('mRecBody'), where: t('mRecWhere') },
  ];
  return (
    <div className="ar-start">
      <header className="ar-hero-head">
        <h1>{t('addTitle')}</h1>
        <p className="muted ar-lead">{t('addLead')}</p>
      </header>

      <div className={`ar-drop ${dragging ? 'over' : ''}`} onClick={onPickAny}>
        <div className="ar-drop-art" aria-hidden="true">
          <span className="ar-drop-sheet back" />
          <span className="ar-drop-sheet mid" />
          <span className="ar-drop-sheet front">
            <Music size={30} />
          </span>
        </div>
        <div className="ar-drop-text">
          <h2>{dragging ? t('dropActive') : t('dropTitle')}</h2>
          <div className="ar-drop-or">
            <span>{t('dropOr')}</span>
          </div>
          <button
            type="button"
            className="btn primary big"
            aria-label={t('dropAria')}
            onClick={(e) => {
              e.stopPropagation();
              onPickAny();
            }}
          >
            <Upload size={22} aria-hidden="true" />
            {t('dropChoose')}
          </button>
          <p className="muted small">{t('dropFormats')}</p>
        </div>
      </div>

      <FindSongs t={t} />

      <h2 className="ar-methods-title">{t('methodsTitle')}</h2>
      <div className="ar-methods">
        {tiles.map((tile, i) => (
          <button key={tile.id} type="button" className={`ar-method m-${tile.id}`} style={{ animationDelay: `${0.04 * i + 0.08}s` }} onClick={() => onMethod(tile.id)}>
            <span className="ar-method-icon" aria-hidden="true">
              {tile.icon}
            </span>
            <span className="ar-method-title">{tile.title}</span>
            <span className="ar-method-body">{tile.body}</span>
            <span className="ar-method-where">
              <Lightbulb size={15} aria-hidden="true" />
              <span>{tile.where}</span>
            </span>
          </button>
        ))}
      </div>

      <p className="ar-privacy muted small">
        <ShieldCheck size={16} aria-hidden="true" />
        {t('privacyNote')}
      </p>
    </div>
  );
}
