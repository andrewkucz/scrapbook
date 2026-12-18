# Open questions

Answered questions move into an ADR and are deleted here.

- **Capture bodies for the AI ([0035](decisions/0035-site-capabilities.md)):** when a recorded task becomes a capability draft, may the model see a few shortened sample values from response bodies (the owner's own data), or only their shapes? Shapes alone make output mappings harder to get right.
- **A headless bridge on the server ([0035](decisions/0035-site-capabilities.md)):** worth running for browser capabilities that don't need a person, given that sites block datacenter IPs and headless browsers? The alternative is to require the owner's bridge for them.
- **Testing write capabilities ([0035](decisions/0035-site-capabilities.md)):** a live test changes real data. Is a confirmed run with input the owner picks enough, or should write capabilities need a dry-run or sandbox input the site offers?
