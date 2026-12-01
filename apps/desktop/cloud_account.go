package main

import (
	"context"
	"crypto/ecdsa"
	"log/slog"
	"os"
	"os/exec"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"runtime"
	"slices"
	"strings"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/heyacli"
)

// The Heya cloud account (heya-relay docs/design/cloud-account.md
// §1.1, §1.3, §1.4, §2.4): signing in, this Mac's heya joining the account,
// the account's devices, and letting a new device use this Mac.

// Cloud nodes can come from the build or HEYA_CLOUD_NODES. Without either,
// the app opens in local mode.
var cloudNodes string

// cloudState is the account page's and the sign-in's state; the UI thread
// owns it, work off it lands through uiUpdate.
type cloudState struct {
	blob   cloud.Blob
	client *cloud.Client
	// session is nil while signed out.
	session *cloud.Session
	region  string

	// Sign-in.
	methods     []string
	methodsNode string
	methodsErr  string
	methodsSeq  int
	email, code string
	invite      string // a new account's invite code
	// inviteErr is the invite error shown for the code inviteErrFor; it goes
	// once the code in the field changes.
	inviteErr, inviteErrFor string
	flow                    *cloud.Flow
	sentAt                  time.Time
	busy                    bool
	err                     string
	// attempt counts sign-ins begun; one cancelled or replaced is ignored
	// when its answer comes (codex-sol).
	attempt int
	// dcode: signing in by a code another Heya approves; dcodeCancel
	// stops its wait.
	dcode       *cloud.DeviceCode
	dcodeCancel context.CancelFunc

	// Approving another device's code.
	approveCode string
	// approveFolded 只在用户收起时为 true，批准新设备默认展开。
	approveFolded bool
	asking        *cloud.Asking
	approving     bool
	approveErr    string
	approveNote   string
	// approved: devices this Mac let in; their "joined" notice is kept unasked.
	approved map[string]bool

	// Account page.
	account    cloud.Account
	activation cloudActivation
	devices    []cloud.Device
	devicesErr string
	// checkedAt: when the account was last read on its own, to find out a
	// removal made elsewhere (codex-sol 第三轮).
	checkedAt     time.Time
	loading       bool
	refreshCancel context.CancelFunc
	renaming      string
	renameText    string
	note          string

	// Another sign-in method being added, and an offer to merge two
	// accounts waiting for the person's answer (cloud_link.go).
	link      *cloudLink
	merge     *cloud.MergeOffer
	mergeOpen bool
	mergeBusy bool
	mergeErr  string
	// An offer with CodeTo: where its code was mailed (empty: not yet), and
	// the code typed.
	mergeSentTo string
	mergeCode   string
	// suggestEmail: GitHub's verified address on no account; the account
	// card offers to add it by email code.
	suggestEmail string

	// This Mac's heya in the account.
	windows bool
	joining bool
	joinErr string
	// joinStop: this Mac's heya is in another account, so joining by itself
	// stops for this run; 「重试」 tries once more.
	joinStop bool
	joinTry  time.Time

	// Devices waiting to use this Mac (decided).
	pending     []heyaapi.CloudPending
	pendingSeen map[string]bool // asked about once this run
	allow       *heyaapi.CloudPending
	allowOpen   bool
	pendingNext time.Time
	// pendingBusy: a pending read is under way; the next waits for it, so an older list never lands after a
	// newer one (复评: a late list without a device closed the notice just shown for it).
	pendingBusy bool
}

// newCloudState reads the nodes and the stored session. A list written wrong
// (the development override, or the build's) still gives the account state,
// with no node in it: the sign-in gate stays (with no state it was gone and
// Heya was used signed out) and nothing is sent anywhere, least of all
// a development session to the real nodes (codex-sol).
func newCloudState(blob cloud.Blob, loggers ...*slog.Logger) *cloudState {
	text := cloudNodes
	if env := os.Getenv("HEYA_CLOUD_NODES"); env != "" {
		text = env
	}
	if text == "" {
		return nil
	}
	nodes, err := cloud.ParseNodes(text)
	cs := newCloudStateFor(nodes, blob, macRegion(), loggers...)
	if err != nil || len(nodes) == 0 {
		cs.err = keepM1Text("cloudAccountInvalidNodes", nil)
	}
	return cs
}

// newCloudStateFor is the state of these nodes, region tried first unless
// the stored session chose another.
func newCloudStateFor(nodes []cloud.Node, blob cloud.Blob, region string, loggers ...*slog.Logger) *cloudState {
	cs := &cloudState{windows: runtime.GOOS == "windows", blob: blob, pendingSeen: map[string]bool{}, region: region}
	session, err := cloud.LoadSession(blob)
	if err != nil && len(loggers) != 0 {
		loggers[0].Error("load cloud session", "err", err)
	}
	cs.session = session
	if session != nil {
		cs.account.Trial, cs.account.Activated = session.Trial, session.Activated
		if session.Region != "" {
			cs.region = session.Region
		}
	}
	cs.client = &cloud.Client{Nodes: cloud.Order(nodes, cs.region)}
	return cs
}

// macRegion is cn on a Mac set to mainland China's region or time zone.
func macRegion() string {
	out, _ := exec.Command("/usr/bin/defaults", "read", "-g", "AppleLocale").Output()
	zone := ""
	if link, err := os.Readlink("/etc/localtime"); err == nil {
		_, zone, _ = strings.Cut(link, "zoneinfo/")
	}
	return cloud.Region(string(out), zone)
}

// cloudKey is the key Heya signs heya's App API with once a session holds
// one: the sign-in comes first on a new Mac, and heya must know the Mac by
// the key it signed in with (design §2.1).
func cloudKey(blob cloud.Blob) func() (*ecdsa.PrivateKey, error) {
	return func() (*ecdsa.PrivateKey, error) {
		if blob != nil {
			if s, _ := cloud.LoadSession(blob); s != nil {
				if k, err := cloud.ParseKey(s.Key); err == nil {
					return k, nil
				}
			}
		}
		return heyaapi.GenerateKey()
	}
}

// loadMethods reads the sign-in methods of the node that answers first.
func (a *App) loadMethods() {
	cs := a.cloud
	cs.methodsSeq++
	seq := cs.methodsSeq
	cs.methods, cs.methodsErr, cs.methodsNode = nil, "", ""
	client := &cloud.Client{Nodes: cs.client.Nodes, HTTP: cs.client.HTTP}
	ctx := a.context()
	a.run(func() {
		methods, node, err := client.Methods(ctx)
		a.uiUpdate(func() {
			if seq != cs.methodsSeq {
				return
			}
			cs.methods, cs.methodsNode, cs.methodsErr = shownMethods(methods), node.ID, cloud.Describe(err)
		})
		a.stateChanged()
	})
}

func shownMethods(methods []string) []string {
	var out []string
	for _, m := range []string{"github", "google", "email"} {
		for _, have := range methods {
			if have == m {
				out = append(out, m)
			}
		}
	}
	return out
}

// newDevice is this Mac as it signs in: with the key it is paired with, or
// a new one before pairing (the pairing then uses it, cloudKey).
func (a *App) newDevice(fresh bool) (cloud.NewDevice, error) {
	name := deviceName()
	if !fresh && a.credStore != nil {
		if creds, err := a.credStore.Load(); err == nil {
			if key, err := creds.Key(); err == nil {
				return cloud.NewDevice{Name: name, Key: key}, nil
			}
		}
	}
	key, err := heyaapi.GenerateKey()
	return cloud.NewDevice{Name: name, Key: key}, err
}

// sendCode mails the code.
func (a *App) sendCode() {
	cs := a.cloud
	email := strings.TrimSpace(cs.email)
	if !strings.Contains(email, "@") || strings.ContainsAny(email, " \t") {
		cs.err = keepM1Text("cloudAccountInvalidEmail", nil)
		return
	}
	cs.busy, cs.err = true, ""
	ctx := a.context()
	a.run(func() {
		flow, err := cs.client.StartCode(ctx, email)
		a.uiUpdate(func() {
			cs.busy = false
			if err != nil {
				cs.err = cloud.Describe(err)
				return
			}
			cs.flow, cs.code, cs.sentAt = &flow, "", a.now()
		})
		a.stateChanged()
	})
}

// finishCode signs in with the mailed code.
func (a *App) finishCode() {
	cs := a.cloud
	if cs.flow == nil || cs.busy {
		return
	}
	code := strings.TrimSpace(cs.code)
	if len(code) != 6 {
		cs.err = keepM1Text("cloudAccountInvalidCode", nil)
		return
	}
	flow := *cs.flow
	a.signIn(func(ctx context.Context, d cloud.NewDevice) (cloud.Login, error) {
		return cs.client.FinishCode(ctx, flow, code, d)
	}, cloud.Mask(flow.To))
}

// startOAuth opens the browser on GitHub's or Google's sign-in; the
// browser comes back to heya://login (oauthURL).
func (a *App) startOAuth(kind string, open func(string)) {
	cs := a.cloud
	// The browser comes back to heya://, which is Heya's, not Heya 预览's.
	if flavor.Preview() {
		cs.err = keepM1Text("cloudPreviewUseEmail", nil)
		return
	}
	cs.busy, cs.err = true, ""
	ctx := a.context()
	a.run(func() {
		flow, err := cs.client.OAuthStart(ctx, kind)
		a.uiUpdate(func() {
			cs.busy = false
			if err != nil {
				cs.err = cloud.Describe(err)
				return
			}
			cs.flow = &flow
			open(flow.URL)
		})
		a.stateChanged()
	})
}

// oauthURL is heya://login?r=… from the browser.
func (a *App) oauthURL(raw string) {
	a.uiUpdate(func() {
		cs := a.cloud
		if cs != nil && cs.session != nil && cs.link != nil && cs.link.flow != nil && cs.link.kind != "email" && !cs.link.busy {
			a.linkOAuthResult(raw)
			return
		}
		if cs == nil || cs.flow == nil || cs.flow.Kind == "email" || cs.busy {
			return
		}
		result, err := cloud.OAuthResult(raw)
		if cloud.Code(err) != "" {
			// The node sent the browser back with a known error.
			cs.err, cs.flow = cloud.Describe(err), nil
			return
		}
		if err != nil {
			return // not a link of this sign-in: the wait goes on
		}
		flow := *cs.flow
		a.signIn(func(ctx context.Context, d cloud.NewDevice) (cloud.Login, error) {
			return cs.client.OAuthFinish(ctx, flow, result, d)
		}, map[string]string{"github": "GitHub", "google": "Google"}[flow.Kind])
		if a.desktop {
			a.openMain() // back from the browser: Heya in front
		}
	})
	a.stateChanged()
}

// signIn finishes a sign-in with this Mac's key; a key the account removed
// before (key-revoked) cannot come back, so the next try uses a new one.
func (a *App) signIn(finish func(context.Context, cloud.NewDevice) (cloud.Login, error), who string) {
	cs := a.cloud
	cs.busy, cs.err = true, ""
	attempt := cs.attempt
	// Signing in is the one way: this Mac's heya joins by itself once
	// it runs, from the first-run guide and from Settings alike.
	ctx := a.context()
	windows := cs.windows
	region, invite, finishWith := cs.region, strings.TrimSpace(cs.invite), finish
	finish = func(ctx context.Context, d cloud.NewDevice) (cloud.Login, error) {
		d.Invite = invite
		return finishWith(ctx, d)
	}
	a.run(func() {
		// Windows sign-in can succeed with a key the old local pairing has revoked.
		// Use a fresh key before starting any flow, including device approval.
		d, err := a.newDevice(windows)
		var login cloud.Login
		rekeyed := windows
		if err == nil {
			login, err = finish(ctx, d)
			if cloud.Code(err) == "key-revoked" {
				if d, err = a.newDevice(true); err == nil {
					login, err = finish(ctx, d)
					rekeyed = true
				}
			}
		}
		var s cloud.Session
		if err == nil {
			var der []byte
			if der, err = heyaapi.MarshalPrivateKey(d.Key); err == nil {
				s = cloud.Session{Account: login.Account, Device: login.Device, Key: der, Name: d.Name, Who: who, Region: region}
			}
		}
		a.uiUpdate(func() {
			if cs.attempt != attempt {
				if login.Device != "" {
					a.discardCloudLogin(login.Device, d.Key)
				}
				return
			}
			if err == nil {
				err = cloud.SaveSession(cs.blob, s)
			}
			if err != nil && windows && login.Device != "" {
				a.discardCloudLogin(login.Device, d.Key)
			}
			cs.busy = false
			a.endCodeWait()
			if err != nil {
				if windows {
					a.log.Warn("windows sign-in key", "result", "sign-in-or-save-failed")
				}
				cs.err = cloud.Describe(err)
				if cloud.Code(err) == "invite-required" { // the flow is used up: back to the form, which has the invite field
					cs.flow, cs.code = nil, ""
					cs.err, cs.inviteErrFor = inviteMessage(invite), invite
					cs.inviteErr = cs.err
				}
				return
			}
			if windows {
				a.log.Info("windows sign-in key", "result", "generated-and-saved")
			}
			cs.stopRefresh()
			cs.activation, cs.account = cloudActivation{recoveredAt: time.Now()}, cloud.Account{}
			cs.session, cs.flow, cs.code, cs.email, cs.invite = &s, nil, "", "", ""
			cs.suggestEmail, cs.note = login.SuggestEmail, ""
			if login.Merge != nil {
				// The address it proved signs in to another account: ask.
				a.offerMerge(login.Merge)
			}
			cs.joinTry, cs.joinStop, cs.joinErr = time.Time{}, false, ""
			a.refreshCloud()
			if rekeyed {
				a.rekeyPairing()
			}
		})
		a.stateChanged()
	})
}

// Release a fresh Windows device if its credentials never became durable.
func (a *App) discardCloudLogin(device string, key *ecdsa.PrivateKey) {
	client := a.cloud.client
	a.run(func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(a.context()), 5*time.Second)
		defer cancel()
		_ = client.Revoke(ctx, cloud.Signer{Device: device, Key: key}, device)
	})
}

func (cs *cloudState) stopRefresh() {
	if cs.refreshCancel != nil {
		cs.refreshCancel()
	}
	cs.refreshCancel, cs.loading = nil, false
}

// signOut removes this Mac from the account (its key can never sign in
// again) and forgets the session; with no node answering, it is forgotten
// here all the same and the device stays listed until removed elsewhere.
func (a *App) signOut() {
	cs := a.cloud
	if cs == nil || cs.session == nil || (cs.windows && cs.joining) {
		return
	}
	session := cs.session
	s := *session
	ctx := a.context()
	a.run(func() {
		if !a.askDanger(locales.CloudAccountSignOut(), locales.CloudAccountSignOutQuestion(), locales.CloudAccountSignOutDetail(), locales.CloudAccountSignOut()) {
			return
		}
		if signer, err := s.Signer(); err == nil {
			_ = cs.client.Revoke(ctx, signer, s.Device)
		}
		a.uiUpdate(func() {
			if cs.session != session {
				return
			}
			if err := cs.blob.Delete(); err != nil {
				cs.note = keepM1Text("cloudAccountDeleteFailed", map[string]any{"error": err.Error()})
				return
			}
			cs.stopRefresh()
			cs.session, cs.devices, cs.account, cs.note = nil, nil, cloud.Account{}, keepM1Text("cloudAccountSignedOut", nil)
			cs.link, cs.merge, cs.mergeOpen, cs.suggestEmail = nil, nil, false, ""
			cs.joinStop, cs.joinErr = false, ""
			cs.activation = cloudActivation{recoveredAt: time.Now()}
			a.loadMethods()
		})
		a.stateChanged()
	})
}

// refreshCloud reads the account and its devices.
func (a *App) refreshCloud() {
	cs := a.cloud
	if cs == nil || cs.session == nil || cs.loading {
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		cs.devicesErr = cloud.Describe(err)
		return
	}
	session := cs.session
	ctx, cancel := context.WithCancel(a.context())
	cs.refreshCancel, cs.loading = cancel, true
	a.run(func() {
		account, aerr := cs.client.Account(ctx, signer)
		devices, err := cs.client.Devices(ctx, signer)
		if err == nil {
			err = aerr
		}
		a.uiUpdate(func() {
			if cs.session != session || ctx.Err() != nil {
				return
			}
			cs.stopRefresh()
			if code := cloud.Code(err); code == "revoked" || code == "unauthorized" {
				// Removed from another device: signed out here too.
				_ = cs.blob.Delete()
				cs.session, cs.devices, cs.note = nil, nil, keepM1Text("cloudAccountRemoved", nil)
				a.loadMethods()
				return
			}
			if aerr == nil {
				// Merged with another account: store its ID with the trial status.
				merged := account.Account != "" && account.Account != session.Account
				if merged {
					session.Account = account.Account
				}
				hasTrialStatus := account.Trial != nil || account.Activated != nil
				if !merged && !hasTrialStatus {
					// A legacy node cannot tell us whether a cached trial has changed.
					account.Trial, account.Activated = session.Trial, session.Activated
				}
				recovered := hasTrialStatus && a.trialExpired() && account.Activated != nil && *account.Activated
				cs.account = account
				if merged || hasTrialStatus {
					a.saveCloudTrial()
				}
				if recovered {
					a.recoverCloudActivation()
					a.state.RetryRelay()
				}
			}
			if err != nil {
				cs.devicesErr = cloud.Describe(err)
				return
			}
			cs.devices, cs.devicesErr = devices, ""
			if s := cs.session; s.Joined && s.HeyaDevice != "" && !slices.ContainsFunc(devices, func(d cloud.Device) bool { return d.ID == s.HeyaDevice }) {
				// Phones may have lost this Mac: removed on another device.
				// A list is not proof (a node behind, a join not seen yet):
				// only heya refused by the account signs this Mac out.
				a.heyaRemovedSignOut(*s)
			}
		})
		a.stateChanged()
	})
}

// heyaRemovedSignOut: this Mac's heya is out of the account for good
// (refused as revoked), so this Mac signs out too, its own key revoked —
// signed in means phones can reach it.
func (a *App) heyaRemovedSignOut(s cloud.Session) {
	cs := a.cloud
	ctx := a.context()
	a.run(func() {
		state, err := heyacli.CloudState(ctx)
		if err != nil || !state.Revoked || state.Device != s.HeyaDevice {
			return
		}
		if signer, err := s.Signer(); err == nil {
			_ = cs.client.Revoke(ctx, signer, s.Device)
		}
		a.uiUpdate(func() {
			if cs.session == nil || cs.session.Device != s.Device {
				return
			}
			_ = cs.blob.Delete()
			cs.stopRefresh()
			cs.session, cs.devices, cs.account, cs.note = nil, nil, cloud.Account{}, keepM1Text("cloudAccountRemovedElsewhere", nil)
			cs.link, cs.merge, cs.mergeOpen, cs.suggestEmail = nil, nil, false, ""
			cs.joinStop, cs.joinErr = false, ""
			a.loadMethods()
		})
		a.stateChanged()
	})
}

// renameDevice names a device of the account anew.
func (a *App) renameDevice(id, name string) {
	cs := a.cloud
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n < 1 || n > 40 {
		cs.note = keepM1Text("cloudAccountNameLength", nil)
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		return
	}
	cs.renaming = ""
	ids := []string{id}
	if s := cs.session; id == s.Device && s.Joined && s.HeyaDevice != "" {
		// One row for this Mac: phones see its heya's name, renamed too.
		ids = append(ids, s.HeyaDevice)
	}
	ctx := a.context()
	a.run(func() {
		var err error
		var done []string
		for _, id := range ids {
			if err = cs.client.Rename(ctx, signer, id, name); err != nil {
				break
			}
			done = append(done, id)
		}
		a.uiUpdate(func() {
			cs.note = ""
			switch {
			case err != nil && len(done) > 0:
				cs.note = keepM1Text("cloudAccountPartialRename", map[string]any{"error": strings.TrimSuffix(cloud.Describe(err), "。")})
			case err != nil:
				cs.note = keepM1Text("cloudAccountRenameFailed", map[string]any{"error": cloud.Describe(err)})
			}
			for i := range cs.devices {
				if slices.Contains(done, cs.devices[i].ID) {
					cs.devices[i].Name = name
				}
			}
		})
		a.stateChanged()
	})
}

// removeDevice removes another device from the account, after asking.
func (a *App) removeDevice(d cloud.Device) {
	cs := a.cloud
	if d.Self {
		a.signOut()
		return
	}
	signer, err := cs.session.Signer()
	if err != nil {
		return
	}
	detail := locales.CloudAccountRemoveDetail()
	if d.Kind == "host" {
		detail = locales.CloudAccountRemoveHostDetail()
	}
	ctx := a.context()
	a.run(func() {
		if !a.askDanger(locales.CloudAccountRemoveDevice(), locales.CloudAccountRemoveQuestion(d.Name), detail, locales.CommonRemove()) {
			return
		}
		err := cs.client.Revoke(ctx, signer, d.ID)
		a.uiUpdate(func() {
			if err != nil {
				cs.note = keepM1Text("cloudAccountRemoveFailed", map[string]any{"error": cloud.Describe(err)})
				return
			}
			cs.note = keepM1Text("cloudAccountRemovedName", map[string]any{"name": d.Name})
			a.refreshCloud()
		})
		a.stateChanged()
	})
}

// cloudTick runs every few seconds: heya joins once signed in and
// paired, and devices waiting to use this Mac are asked about.
func (a *App) cloudTick(ctx context.Context, snapshot appstate.Snapshot) {
	cs := a.cloud
	// Signed out the window is the sign-in page: devices are told of once
	// Heya is signed in.
	if cs == nil || cs.session == nil {
		return
	}
	now := a.now()
	// Recheck activation and device revocation even if heya is disconnected.
	if now.Sub(cs.checkedAt) > 10*time.Minute && !cs.loading {
		cs.checkedAt = now
		a.refreshCloud()
	}
	if a.syncTrialGate() || (snapshot.Connection != appstate.Connected && snapshot.Connection != appstate.Locked) {
		return
	}
	if a.lockedTick(snapshot, now) {
		return
	}
	if cs.session != nil && !cs.session.Joined && !cs.joinStop && !cs.joining && now.Sub(cs.joinTry) > time.Minute {
		a.joinHeya()
	}
	if now.Before(cs.pendingNext) || cs.pendingBusy {
		return
	}
	cs.pendingNext, cs.pendingBusy = now.Add(5*time.Second), true
	a.run(func() {
		pending, err := a.state.CloudPending(ctx)
		a.uiUpdate(func() {
			cs.pendingBusy = false
			if appstate.IsNotFound(err) {
				// Not in a cloud account (or a heya from before it): look again later.
				cs.pending, cs.pendingNext = nil, a.now().Add(time.Minute)
				return
			}
			if err != nil {
				return
			}
			cs.pending = pending
			// A notice another Heya (a second Mac, or Heya 预览 beside Heya) already answered is no longer
			// pending: close it unanswered, so it is not answered twice (高风险评审, 2026-11-22).
			// It was not answered here: should it be pending again, it is told of again.
			if cs.allow != nil && !slices.ContainsFunc(pending, func(q heyaapi.CloudPending) bool { return q.Device == cs.allow.Device }) {
				delete(cs.pendingSeen, cs.allow.Device)
				cs.allow, cs.allowOpen = nil, false
			}
			if cs.allow == nil {
				for i := range pending {
					if p := pending[i]; !cs.pendingSeen[p.Device] && (cs.approved[p.Device] || cs.approved[p.Cloud]) {
						// Let in from here a moment ago: nothing to tell.
						cs.pendingSeen[p.Device] = true
						a.answerAllow(p, nil)
						continue
					}
					if !cs.pendingSeen[pending[i].Device] {
						cs.pendingSeen[pending[i].Device] = true
						p := pending[i]
						cs.allow, cs.allowOpen = &p, true
						break
					}
				}
			}
		})
		a.stateChanged()
	})
}

// answerAllow answers "a device joined your account" (: signing in is enough,
// it can use this Mac already): keep it (also what closing the notice does,
//), or remove it — from this Mac at once and from the
// account under its cloud ID.
func (a *App) answerAllow(p heyaapi.CloudPending, accept *bool) {
	cs := a.cloud
	cs.allow, cs.allowOpen = nil, false
	if accept == nil {
		keep := true
		accept = &keep
	}
	ctx := a.context()
	keep := *accept
	a.run(func() {
		err := a.state.CloudAllow(ctx, p.Device, keep)
		// 404: heya no longer has this notice (another Heya answered it first, or this heya is not in the account,
		// src/cloud/routes.ts). Removing still removes it from the account; keeping has nothing left to do.
		elsewhere := appstate.IsNotFound(err)
		if elsewhere {
			err = nil
		}
		var removeErr error
		signedIn := cs.session != nil
		if err == nil && !keep && signedIn {
			id := p.Cloud
			if id == "" {
				id = p.Device
			}
			signer, e := cs.session.Signer()
			if e == nil {
				e = cs.client.Revoke(ctx, signer, id)
			}
			removeErr = e
		}
		a.uiUpdate(func() {
			switch {
			case err != nil:
				cs.note = keepM1Text("cloudAccountAllowFailed", map[string]any{"error": err.Error()})
			case keep:
				cs.note = ""
			case !signedIn && elsewhere:
				cs.note = keepM1Text("cloudAccountRemoveAnsweredSignedOut", map[string]any{"name": p.Name})
			case !signedIn:
				cs.note = keepM1Text("cloudAccountRemoveSignedOut", map[string]any{"name": p.Name})
			case removeErr != nil:
				cs.note = keepM1Text("cloudAccountRemovePartial", map[string]any{"name": p.Name, "error": cloud.Describe(removeErr)})
			case elsewhere:
				cs.note = keepM1Text("cloudAccountRemovedAnswered", map[string]any{"name": p.Name})
				a.refreshCloud()
			default:
				cs.note = keepM1Text("cloudAccountRemovedName", map[string]any{"name": p.Name})
				a.refreshCloud()
			}
			cs.pendingNext = time.Time{}
			kept := cs.pending[:0]
			for _, q := range cs.pending {
				if q.Device != p.Device {
					kept = append(kept, q)
				}
			}
			cs.pending = kept
		})
		a.stateChanged()
	})
}

func (a *App) watchCloud(ctx context.Context) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			a.uiUpdate(func() {
				snapshot := a.state.Snapshot()
				a.windowsPairConnected(ctx, snapshot)
				a.cloudTick(ctx, snapshot)
			})
		}
	}
}
