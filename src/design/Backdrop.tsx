/** Two faint, slow pastel blobs behind the public homepage and sign-in only. Never behind the calendar or any reading surface. */
import { memo } from 'react';

export const Backdrop = memo(function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <div className="blob b1" />
      <div className="blob b2" />
    </div>
  );
});
