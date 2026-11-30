package appstate

import (
	"context"
	"errors"
)

// pluginAPI is the feature modules' way through pal (docs/design/app.md
// 「功能模块」): which services pal passes on to, and a request to one.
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

// PluginNames are the feature services pal on this Mac serves; an old pal
// answers 404.
func (s *State) PluginNames(ctx context.Context) ([]string, error) {
	api, err := s.plugins()
	if err != nil {
		return nil, err
	}
	return api.Plugins(ctx)
}

// Plugin sends a feature's GET or POST through pal to its service.
func (s *State) Plugin(ctx context.Context, method, name, path string, body []byte) ([]byte, error) {
	api, err := s.plugins()
	if err != nil {
		return nil, err
	}
	return api.Plugin(ctx, method, name, path, body)
}
