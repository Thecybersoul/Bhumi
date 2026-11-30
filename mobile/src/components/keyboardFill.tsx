import { useEffect, useRef, useState } from 'react'
import { Keyboard, KeyboardAvoidingView, Platform, View, type ViewStyle } from 'react-native'

/* Keeps a screen's input above the keyboard.

   Android: Expo SDK 57 draws edge to edge, so the system no longer
   resizes the window when the keyboard opens and a plain
   KeyboardAvoidingView with no behavior does nothing: the keyboard sat on
   top of the text box. Here the screen's bottom edge is measured against
   the top of the keyboard (both in screen coordinates, so it does not
   matter how tall the header or status bar is) and the overlap becomes
   bottom padding.

   iOS keeps KeyboardAvoidingView (offset 90 is the header). The web export
   has no on-screen keyboard to avoid. */
export default function KeyboardFill({ children, style, iosOffset = 90 }: { children: React.ReactNode; style?: ViewStyle; iosOffset?: number }) {
  const ref = useRef<View>(null)
  const [pad, setPad] = useState(0)

  useEffect(() => {
    if (Platform.OS !== 'android') return
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      ref.current?.measureInWindow((_x, y, _w, h) => setPad(Math.max(0, Math.round(y + h - e.endCoordinates.screenY))))
    })
    const hide = Keyboard.addListener('keyboardDidHide', () => setPad(0))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  if (Platform.OS === 'ios') {
    return (
      <KeyboardAvoidingView style={[{ flex: 1 }, style]} behavior="padding" keyboardVerticalOffset={iosOffset}>
        {children}
      </KeyboardAvoidingView>
    )
  }
  return (
    <View ref={ref} collapsable={false} style={[{ flex: 1 }, style, Platform.OS === 'android' ? { paddingBottom: pad } : null]}>
      {children}
    </View>
  )
}
