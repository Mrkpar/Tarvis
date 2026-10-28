# Tarvis coding worker

The coding worker exposes filesystem, Git, command execution, and keep-awake operations to Tarvis. Set `TARVIS_CODING_WORKER_TOKEN` on both the worker and Tarvis server; restrict `TARVIS_WORKSPACE_ROOTS` to trusted workspaces.

## Music video rendering

The music-video workflow transfers Brev ZIP archives and a generated SVG mood scene to Shadow using the authenticated `/write-file-base64` endpoint. Files are restricted to approved workspace roots and each transfer is limited to 80 MiB. Shadow needs PowerShell, Microsoft Edge, FFmpeg, and FFprobe on `PATH`. The renderer extracts each Brev archive, interleaves songs from separate generations so generated pairs are not adjacent, concatenates the audio, renders the SVG artwork to PNG, and exports an H.264/AAC MP4. Output is saved beneath `data/music-projects` in the approved Tarvis workspace. The first-run test uses two prompts/four tracks; YouTube publishing is not part of this workflow.
