/** Static swatches of states the main fixture does not reach. Visual vocabulary only; nothing here is wired. */
export function StateSheet() {
  return (
    <section className="sheet" aria-labelledby="sheet-title">
      <p className="eyebrow">Specimen sheet</p>
      <h2 id="sheet-title">States the sample day does not reach</h2>
      <p className="note">Static swatches for stage 03 and 05 to build against. None of these are wired.</p>
      <div className="sheet-grid">
        <figure>
          <div className="swatch-stack">
            <div className="block block--anchor"><div className="block-hit"><span className="block-title">Gym</span><span className="block-time">17:40–18:40</span><span className="block-kind">fixed</span></div></div>
            <div className="collision"><span>Overlaps Dinner by 20 min. Nothing was moved or removed.</span></div>
            <div className="block block--anchor"><div className="block-hit"><span className="block-title">Dinner</span><span className="block-time">18:20–19:05</span><span className="block-kind">fixed</span></div></div>
          </div>
          <figcaption>Anchor collision. Both anchors stay visible; the overlap is named, and the move cannot be kept until it is resolved.</figcaption>
        </figure>
        <figure>
          <div className="swatch-stack">
            <div className="block block--flex block--deficit"><div className="block-hit"><span className="block-title">Essay draft</span><span className="block-time">15:10–15:50</span><span className="chip chip--delta">20 min short of its 1 h minimum</span></div></div>
          </div>
          <figcaption>Deficit. The block keeps its real, shorter length. It is never drawn at a length it does not have.</figcaption>
        </figure>
        <figure>
          <div className="swatch-stack">
            <div className="empty"><p className="block-title">No fixed points yet</p><p>Add the parts of the day that cannot move. Flexible work fills in around them.</p><span className="btn btn--solid">Add an anchor</span></div>
          </div>
          <figcaption>Empty day. One action, stated in the product’s own terms.</figcaption>
        </figure>
        <figure>
          <div className="swatch-stack">
            <p className="banner"><strong>Saved on this device.</strong> Sync is unreachable; it will retry. Your edits are not waiting on it.</p>
            <p className="banner banner--warn"><strong>Changed on another device.</strong> Compare the two versions before choosing. Neither is overwritten.</p>
            <p className="banner banner--warn"><strong>This browser is not saving.</strong> Storage is blocked. Export a copy to keep today’s plan.</p>
            <div className="skeleton" role="img" aria-label="Loading day"><span /><span /><span /></div>
          </div>
          <figcaption>Offline, sync conflict, storage failure, loading.</figcaption>
        </figure>
      </div>
    </section>
  );
}
