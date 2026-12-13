import { svelteKitHandler } from 'better-auth/svelte-kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { auth } from '#lib/server/auth.js';

export const handle: Handle = ({ event, resolve }) =>
	svelteKitHandler({ auth, event, resolve, building });
