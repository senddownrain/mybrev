# Prayer tag visibility regression

The captures use synthetic data in the Firebase Auth and Firestore emulators. No production tag was edited.

| Viewport and theme | Before | Saving | After |
| --- | --- | --- | --- |
| 1280 px, light | [Before](1280-light-before.png) | [Saving](1280-light-during.png) | [After](1280-light-after.png) |
| 1280 px, dark | [Before](1280-dark-before.png) | [Saving](1280-dark-during.png) | [After](1280-dark-after.png) |
| 390 px, light | [Before](390-light-before.png) | [Saving](390-light-during.png) | [After](390-light-after.png) |
| 390 px, dark | [Before](390-dark-before.png) | [Saving](390-dark-during.png) | [After](390-dark-after.png) |

On the production source revision, injected delays reduced switch opacity from 1 to 0.38 at the start of preview. The switches stayed dimmed through save and verify. Reload then unmounted every row. [Dimmed switches](baseline-disabled.png) · [Empty list during reload](baseline-reload.png)

The baseline emulator run measured 1.74 s for preview, 1.21 s for save and 1.31 s for verify with delays injected at each step. Reload was held for 1.5 s before the Firestore read. These numbers characterize the reproduction. The available production identity received HTTP 403 from Cloud Logging, so the timings of the reported production operation are unknown.

On the fixed path the browser verifies the commit receipt and reloads the catalog. Only an uncertain commit needs a separate verify call. Two reads of the existing control document confirm that the replacement snapshot spans no catalog version change.

The test checks layout and scroll position, the active tab and search, independent tag visibility, category membership and access, conflict handling, failures at each step, the reload deadline, access revocation, and logout during an outstanding request.
