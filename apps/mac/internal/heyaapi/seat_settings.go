package heyaapi

import (
	"context"
	"encoding/json"
	"net/http"
)

// SeatStatus reads what each seat is doing and the dispatch switch.
func (c *Client) SeatStatus(ctx context.Context) (SeatStatusResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/seats/status", nil, performOptions{})
	if err != nil {
		return SeatStatusResponse{}, err
	}
	var response SeatStatusResponse
	if err := decode(data, &response); err != nil {
		return SeatStatusResponse{}, err
	}
	return response, nil
}

// SetSeatRoles replaces the three default orders (PUT /api/seats/roles).
func (c *Client) SetSeatRoles(ctx context.Context, roles SeatRoles) error {
	body, err := json.Marshal(map[string]any{"roles": roles})
	if err != nil {
		return err
	}
	_, _, err = c.perform(ctx, http.MethodPut, "/api/seats/roles", body, performOptions{})
	return err
}

// SetSeatModel sets the model and tier a seat runs on (PUT /api/seats/model).
func (c *Client) SetSeatModel(ctx context.Context, name, model, effort string) (SeatModelResponse, error) {
	body, err := json.Marshal(map[string]any{"name": name, "model": model, "effort": effort})
	if err != nil {
		return SeatModelResponse{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPut, "/api/seats/model", body, performOptions{})
	if err != nil {
		return SeatModelResponse{}, err
	}
	var response SeatModelResponse
	if err := decode(data, &response); err != nil {
		return SeatModelResponse{}, err
	}
	return response, nil
}

// SetDispatch turns dispatch off (span: midnight, 2h or forever; empty is
// midnight) or, with off false, back on, the way aiw off / on do.
func (c *Client) SetDispatch(ctx context.Context, off bool, span string) (DispatchState, error) {
	request := map[string]any{"off": off}
	if off && span != "" {
		request["for"] = span
	}
	body, err := json.Marshal(request)
	if err != nil {
		return DispatchState{}, err
	}
	_, data, err := c.perform(ctx, http.MethodPut, "/api/dispatch", body, performOptions{})
	if err != nil {
		return DispatchState{}, err
	}
	var response DispatchState
	if err := decode(data, &response); err != nil {
		return DispatchState{}, err
	}
	return response, nil
}

// Seats reads the configured seats, the main seat and the dispatch order.
func (c *Client) Seats(ctx context.Context) (SeatsResponse, error) {
	_, data, err := c.perform(ctx, http.MethodGet, "/api/seats", nil, performOptions{})
	if err != nil {
		return SeatsResponse{}, err
	}
	var response SeatsResponse
	if err := decode(data, &response); err != nil {
		return SeatsResponse{}, err
	}
	return response, nil
}
