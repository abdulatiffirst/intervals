// Runs before the first paint, so the light theme never flashes dark.
if (localStorage.getItem('intervals.theme') === 'light') document.documentElement.classList.add('light')
