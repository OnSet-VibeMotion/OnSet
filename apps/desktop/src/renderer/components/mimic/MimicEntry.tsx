import { useState } from 'react';
import { Icon } from '../Icon';
import { MimicPanel } from './MimicPanel';

/** Projectless Home entry; keeping modal state here avoids changing the project rail's layout. */
export function MimicEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="rail-btn" id="open-video-mimic" onClick={() => setOpen(true)}>
        <Icon name="film" size={14} />
        参考视频提取风格 / Video Mimic
      </button>
      {open && <MimicPanel onClose={() => setOpen(false)} />}
    </>
  );
}
