package push

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/jakerobb/restock-radar/internal/store"
)

// The owner's alerts: with push.owner_id set, every product on the watch list
// that the owner put there (from the config or the web UI) is kept subscribed
// under the owner's own subscriber ID, so their alerts take the same path as
// any subscriber's. A product added to the list is subscribed to, with the
// defaults a new subscription has; one taken off is unsubscribed. What the
// owner changes in the web app is theirs: a subscription they change keeps
// their settings, one they remove isn't made again, and one they had made
// before the product was watched is never removed.
//
// This is the one place this server holds a subscriber ID; it never sees
// anyone else's.

// ownerEvery is how often the watch list is compared with what was subscribed.
// The comparison is local; the service is called only when they differ.
const ownerEvery = time.Minute

// ownerRetry is how long to wait after the service refused or failed.
const ownerRetry = 15 * time.Minute

// OwnerAPI is the subscriber service's routes for one subscriber; *Client
// (AsSubscriber) is the real one.
type OwnerAPI interface {
	Subscriptions(ctx context.Context) ([]OwnedSubscription, error)
	Subscribe(ctx context.Context, product, region string) (string, error)
	Unsubscribe(ctx context.Context, id string) error
}

// ownerFingerprint tells one owner ID's records from another's, without
// keeping the ID.
func ownerFingerprint(id string) string {
	sum := sha256.Sum256([]byte("restock-radar owner " + id))
	return hex.EncodeToString(sum[:8])
}

// KeepOwner brings the owner's subscriptions in step with the watch list. It
// waits ownerRetry after a failure.
func (s *Service) KeepOwner(ctx context.Context) {
	if s.now().Before(s.ownerRetryAt) {
		return
	}
	added, removed, err := s.keepOwner(ctx)
	if added > 0 || removed > 0 {
		slog.Info("push: kept the owner's subscriptions in step with the watch list", "subscribed", added, "unsubscribed", removed)
	}
	if err == nil || ctx.Err() != nil {
		return
	}
	s.ownerRetryAt = s.now().Add(ownerRetry)
	if IsAPIError(err, http.StatusConflict, "subscription_limit") {
		slog.Warn("push: the owner's subscriber ID is at its limit of subscriptions, so some watched products aren't subscribed; remove some in the web app",
			"retry_in", ownerRetry.String())
		return
	}
	slog.Error("push: failed to keep the owner's subscriptions in step with the watch list", "err", err, "retry_in", ownerRetry.String())
}

func (s *Service) keepOwner(ctx context.Context) (added, removed int, err error) {
	watched, err := s.store.WatchedProducts(ctx)
	if err != nil {
		return 0, 0, err
	}
	kept, err := s.store.OwnerSubscriptions(ctx, s.ownerKey)
	if err != nil {
		return 0, 0, err
	}
	want := make(map[store.WatchedProduct]bool, len(watched))
	for _, w := range watched {
		want[w] = true
	}
	have := make(map[store.WatchedProduct]bool, len(kept))
	for _, k := range kept {
		have[k.WatchedProduct] = true
	}

	// Unsubscribing first makes room under the service's limit.
	for _, k := range kept {
		if want[k.WatchedProduct] {
			continue
		}
		if !k.Adopted {
			if err := s.ownerAPI.Unsubscribe(ctx, k.Subscription); err != nil {
				return added, removed, fmt.Errorf("unsubscribing the owner from %s/%s: %w", k.Region, k.Product, err)
			}
		}
		if err := s.store.ForgetOwnerSubscription(ctx, k.WatchedProduct); err != nil {
			return added, removed, err
		}
		removed++
	}

	var missing []store.WatchedProduct
	for _, w := range watched {
		if !have[w] {
			missing = append(missing, w)
		}
	}
	if len(missing) == 0 {
		return added, removed, nil
	}
	// The owner may have subscribed to some already: those are adopted rather
	// than made again, which would replace their settings.
	existing, err := s.ownerAPI.Subscriptions(ctx)
	if err != nil {
		return added, removed, fmt.Errorf("reading the owner's subscriptions: %w", err)
	}
	theirs := make(map[store.WatchedProduct]string, len(existing))
	for _, e := range existing {
		if e.SKU == nil && e.Region != nil {
			theirs[store.WatchedProduct{Region: *e.Region, Product: e.Product}] = e.ID
		}
	}
	for _, w := range missing {
		o := store.OwnerSubscription{WatchedProduct: w}
		if id, ok := theirs[w]; ok {
			o.Subscription, o.Adopted = id, true
		} else if o.Subscription, err = s.ownerAPI.Subscribe(ctx, w.Product, w.Region); err != nil {
			return added, removed, fmt.Errorf("subscribing the owner to %s/%s: %w", w.Region, w.Product, err)
		}
		if err := s.store.RecordOwnerSubscription(ctx, s.ownerKey, o); err != nil {
			return added, removed, errors.Join(err, fmt.Errorf("subscription %s is not recorded, so it will be found and adopted next time", o.Subscription))
		}
		added++
	}
	return added, removed, nil
}
