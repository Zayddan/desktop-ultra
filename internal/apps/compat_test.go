package apps

import "testing"

// The first manifests of the example apps, for 0.1.0: installed then, they
// still start.
func TestFirstManifests(t *testing.T) {
	for name, manifest := range map[string]string{
		"markdown": `
{
  "id": "io.github.zayddan.markdown",
  "name": "Markdown",
  "version": "1.0.0",
  "description": "Write Markdown with a live preview. It only reads and saves the files you choose.",
  "author": "Zayddan",
  "homepage": "https://github.com/Zayddan/desktop-ultra-examples",
  "license": "MIT",
  "icon": "icon.svg",
  "app": { "entry": "index.html", "width": 980, "height": 640 },
  "permissions": ["dialog"],
  "opens": [{ "extensions": ["md", "markdown"] }]
}
`,
		"cron": `
{
  "id": "io.github.zayddan.cron",
  "name": "Cron Jobs",
  "version": "1.0.0",
  "description": "See and edit your scheduled tasks (your crontab): when they run next, run one now, turn one off.",
  "author": "Zayddan",
  "homepage": "https://github.com/Zayddan/desktop-ultra-examples",
  "license": "MIT",
  "icon": "icon.svg",
  "app": { "entry": "index.html", "width": 880, "height": 560 },
  "backend": { "command": ["python3", "backend.py"] },
  "permissions": ["backend", "dialog"],
  "widgets": [
    {
      "id": "next",
      "name": "Next Tasks",
      "description": "Your scheduled tasks that run next.",
      "entry": "widget.html",
      "sizes": ["small", "medium", "large"]
    }
  ]
}
`,
	} {
		dir := app(t, manifest)
		write(t, dir, "widget.html", "<p>hi</p>")
		m, err := Load(dir)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		// apps from before the sandbox count on the whole account
		if m.Backend != nil && !m.FullAccount() {
			t.Errorf("%s: its program lost the account's rights", name)
		}
	}
}
