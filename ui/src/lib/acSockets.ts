import { baseSlug } from './convertPlan';
import { factBySlug, type AcSockets } from './productFacts';

/** The PDUs and UPSes, by slug. A PDU is fed from a UPS socket when there is one; a UPS is always fed from a wall outlet. */
const AC_SOCKETS = factBySlug('acSockets');

/** The AC sockets a product with this slug provides; undefined for one that isn't a PDU or UPS. */
export const acSocketsOf = (slug: string): AcSockets | undefined => AC_SOCKETS[baseSlug(slug)];
