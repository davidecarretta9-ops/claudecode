export type Mood = 'door' | 'idle' | 'live' | 'calm';

/** Lo sfondo: una luce per ciascun modello. Aspetto e movimento sono in globals.css. */
export function Lights({ mood }: { mood: Mood }) {
  return (
    <div className="lights" data-mood={mood} aria-hidden>
      <div className="deep">
        <i />
      </div>
      <div className="gpt">
        <i />
      </div>
      <div className="claude">
        <i />
      </div>
      {mood === 'door' && (
        <>
          <div className="half gpt" />
          <div className="half claude" />
        </>
      )}
    </div>
  );
}
