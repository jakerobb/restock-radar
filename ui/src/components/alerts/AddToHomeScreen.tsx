/** How to add the site to the home screen on an iPhone or iPad, which iOS asks for before a site may send notifications. */
export function AddToHomeScreen() {
  return (
    <div className="space-y-2">
      <p>On an iPhone or iPad, alerts come only to sites added to the home screen. To add this one:</p>
      <ol className="list-decimal space-y-1 pl-6">
        <li>
          Tap the Share button <span aria-hidden>(the square with an arrow)</span> in Safari's toolbar.
        </li>
        <li>Choose Add to Home Screen, then Add.</li>
        <li>Open Restock Radar from your home screen, come back to this product and choose Get alerts again.</li>
      </ol>
    </div>
  );
}
