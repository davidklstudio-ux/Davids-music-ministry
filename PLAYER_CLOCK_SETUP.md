# Player clock setup

Tempo is displayed as whole-number BPM. EQ gain uses dB. The audio engine keeps precise timing internally and changes tempo with pitch-preserving time stretching.

## Internal: player is master

1. Load an Audio Style and choose **Internal — player is master**.
2. Connect the keyboard and select the MIDI output that feeds it.
3. Set the keyboard to receive external MIDI clock. The exact menu depends on the Yamaha model.
4. Set BPM in the player, then press Play. The player sends MIDI Start/Clock/Stop with the audio timeline. Your chosen Internal BPM stays in place when loading another style; the header also shows the file’s source BPM.

## External: keyboard is master

1. Choose **External — keyboard is master** and select the keyboard MIDI input.
2. Enable clock and transport output on the keyboard.
3. Start playback from the keyboard. Player tempo follows the incoming clock; manual tempo controls are disabled in this mode.
4. If clock is lost, the player reports it rather than silently becoming the master.

Style loads and variation changes preserve clock source, selected MIDI ports and mixer settings. They do not send keyboard Reset or change its MIDI configuration. A newly loaded style is stopped until playback is started again.

The current style filename, source BPM and time signature appear above the controls, including styles opened from favorites. The tempo control shows the current playing BPM.

## Devices and access

Browser MIDI requires a supported secure browser (desktop Chrome or Edge). Safari can play styles with the on-screen controls but does not provide this USB MIDI connection. Browser suspension and USB/audio-device latency can affect synchronization. A major clock scheduling interruption stops the master clock with a warning instead of sending a burst of stale pulses. Physical keyboard testing is still required for a particular setup.

Owner approval gives lifetime account access unless the owner revokes it. A signed offline device license still requires an online check at least every 24 hours. That check does not require requesting approval again.

## Ableton Link

Internal/External MIDI clock is implemented separately from Ableton Link. True Link uses Ableton’s native networking SDK and needs a native companion for the browser. The SDK is available under GPLv2+ or a proprietary license. No Ableton Link support is claimed or shipped until the owner chooses that integration and license.

Official references: https://ableton.github.io/ and https://github.com/Ableton/link
