<script lang="ts">
	import '@fontsource-variable/host-grotesk/wght.css';
	import '@fontsource-variable/geist-mono/wght.css';
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<title>Guess a list from two things on it</title>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}
