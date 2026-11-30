package appstate

import (
	"context"
	"errors"
)

// pluginAPI is the feature modules' way through heya (docs/design/app.md
// 「功能模块」): which services heya passes on to, and a request to one.
type pluginAPI interface {
	Plugins(ctx context.Context) ([]string, error)
	Plugin(ctx context.Context, method, name, path string, body []byte) ([]byte, error)
}

var errNotPaired = errors.New("appstate: not paired")

func (s *State) plugins() (pluginAPI, error) {
	api, ok := s.currentAPI().(pluginAPI)
	if !ok {
		return nil, errNotPaired
	}
	return api, nil
}

// PluginNames are the feature services heya on this Mac serves; an old heya
// answers 404.
func (s *State) PluginNames(ctx context.Context) ([]string, error) {
	api, err := s.plugins()
	if err != nil {
		return nil, err
	}
	return api.Plugins(ctx)
}

// Plugin sends a feature's GET or POST through heya to its service.
func (s *State) Plugin(ctx context.Context, method, name, path string, body []byte) ([]byte, error) {
	api, err := s.plugins()
	if err != nil {
		return nil, err
	}
	return api.Plugin(ctx, method, name, path, body)
}
